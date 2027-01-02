/** M4 · 学生可见性 / 我的试卷 / 卷树过滤（visibility.mjs）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPapersAccess } from '../../../runtime/v4/papers/visibility.mjs';
import { createFakeAccounts } from '../helpers/fake-accounts.mjs';

function setup() {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-mypapers-'));
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    const store = {
        version: 1,
        sourceGroups: { x: 1 },
        paperTree: {
            nodes: [
                { id: 'F1', type: 'folder', name: '力学篇', parent: null },
                { id: 'F2', type: 'folder', name: '第 01 章', parent: 'F1' },
                { id: 'F3', type: 'folder', name: '热学篇', parent: null },
                {
                    id: 'P1', type: 'paper', name: '力学卷 A', parent: 'F2', ids: ['Q1', 'Q2'],
                    publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: 'U-t1', publishedByName: '张老师', publishedAt: '2027-01-02T08:00:00.000Z', version: 1, snapshot: { qids: ['Q1', 'Q2'], count: 2, exportConfig: { template: 'guaExam' }, takenAt: '2027-01-02T08:00:00.000Z' } }
                },
                {
                    id: 'P2', type: 'paper', name: '指定学生卷', parent: null, ids: ['Q3'],
                    publish: { status: 'published', audience: 'student_ids', studentIds: ['U-s1'], answerOverride: 'allow', publishedBy: 'U-t2', publishedByName: '李老师', publishedAt: '2027-01-03T08:00:00.000Z', version: 1, snapshot: { qids: ['Q3'], count: 1, exportConfig: null, takenAt: '2027-01-03T08:00:00.000Z' } }
                },
                {
                    id: 'P3', type: 'paper', name: '未发布卷', parent: 'F3', ids: ['Q4'],
                    publish: { status: 'draft', audience: 'my_students', answerOverride: 'inherit', publishedBy: 'U-t1', publishedByName: '张老师', publishedAt: '2027-01-01T08:00:00.000Z', version: 2, snapshot: { qids: ['Q4'], count: 1, exportConfig: null, takenAt: '2027-01-01T08:00:00.000Z' } }
                },
                { id: 'P4', type: 'paper', name: '别人老师的卷', parent: null, ids: ['Q5'], publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: 'U-t2', publishedByName: '李老师', publishedAt: '2027-01-04T08:00:00.000Z', version: 1, snapshot: { qids: ['Q5'], count: 1, exportConfig: null, takenAt: '2027-01-04T08:00:00.000Z' } } }
            ]
        }
    };
    fs.writeFileSync(path.join(dir, 'papers.json'), `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    const accounts = createFakeAccounts();
    const access = createPapersAccess({ dataRoot, log: () => {} });
    return {
        dataRoot,
        accounts,
        access,
        s1: accounts.getById('U-s1'), // U-t1 的学生：应看到 P1（my_students）+ P2（指定给自己）
        s2: accounts.getById('U-s2'),
        s3: accounts.getById('U-s3'), // U-t2 的学生：P2（不在名单）/P4（my_students 属于 U-t2 → 可见）
        t1: accounts.getById('U-t1')
    };
}

test('visible：my_students 按老师归属、student_ids 按名单、未发布/别人的不可见；老师禁用则不可见', () => {
    const { access, accounts, accounts: acc } = setup();
    const nodes = access.readNodes();
    const p1 = nodes.find((n) => n.id === 'P1');
    const p2 = nodes.find((n) => n.id === 'P2');
    const p3 = nodes.find((n) => n.id === 'P3');
    const p4 = nodes.find((n) => n.id === 'P4');
    const s1 = accounts.getById('U-s1');
    const s3 = accounts.getById('U-s3');
    const t1 = accounts.teacherOf(s1);
    assert.equal(access.visible(p1, s1, t1), true, 'P1 发给 U-t1 的全部学生');
    assert.equal(access.visible(p2, s1, t1), true, 'P2 指定给 U-s1');
    assert.equal(access.visible(p2, accounts.getById('U-s2'), accounts.teacherOf(accounts.getById('U-s2'))), false, 'P2 未指定 U-s2');
    assert.equal(access.visible(p3, s1, t1), false, '未发布不可见');
    assert.equal(access.visible(p4, s1, t1), false, '别老师的 my_students 不可见');
    assert.equal(access.visible(p4, s3, accounts.teacherOf(s3)), true, 'U-s3 是 U-t2 学生 → P4 可见');

    acc.setStudentAnswerAccess('U-t1', false);
    acc.getById('U-t1').status = 'disabled';
    assert.equal(access.visible(p1, s1, acc.teacherOf(s1)), false, '发布老师被禁用 → 不可见');
});

test('listMyPapers：只列可见卷、按发布时间倒序、带 folderPath', () => {
    const ctx = setup();
    const list = ctx.access.listMyPapers(ctx.s1, ctx.accounts);
    assert.deepEqual(list.map((i) => i.paperId), ['P2', 'P1'], 'P2 更新在前；未发布的 P3 与别人的 P4 不出现');
    const p1 = list.find((i) => i.paperId === 'P1');
    assert.equal(p1.folderPath, '力学篇 / 第 01 章');
    assert.equal(p1.questionCount, 2);
    assert.equal(p1.publisherName, '张老师');
    assert.equal('publish' in p1, false);
});

test('getMyPaper：答案生效值按 覆盖 × 老师开关；不可见返回 null', () => {
    const ctx = setup();
    // P1 inherit + t1 开关 off → 不可见
    let res = ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'P1');
    assert.equal(res.answerVisible, false);
    assert.equal(res.answerSource, 'teacher_default');
    // P2 allow → 可见
    res = ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'P2');
    assert.equal(res.answerVisible, true);
    assert.equal(res.answerSource, 'paper_override');
    // 老师开开关 → P1 可见
    ctx.accounts.setStudentAnswerAccess('U-t1', true);
    res = ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'P1');
    assert.equal(res.answerVisible, true);
    // 未发布 / 别人的 → null
    assert.equal(ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'P3'), null);
    assert.equal(ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'P4'), null);
    assert.equal(ctx.access.getMyPaper(ctx.s1, ctx.accounts, 'NOPE'), null);
});

test('filterPapersText：学生卷树只留可见卷 + 祖先文件夹；去 publish/file/sourceGroups；stats 重算', () => {
    const ctx = setup();
    const raw = fs.readFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), 'utf8');
    const response = JSON.stringify({ ok: true, ...JSON.parse(raw), stats: { papers: 4, folders: 3, questions: 6 }, file: '/secret/papers.json' });
    const filtered = JSON.parse(ctx.access.filterPapersText(response, ctx.s1, ctx.accounts));
    assert.deepEqual(filtered.paperTree.nodes.map((n) => n.id).sort(), ['F1', 'F2', 'P1', 'P2'], '保留 P1/P2 及其祖先文件夹 F1/F2；F3/P3/P4 不在');
    for (const node of filtered.paperTree.nodes) {
        assert.equal('publish' in node, false, '学生响应不暴露 publish（含 studentIds）');
    }
    assert.equal('file' in filtered, false);
    assert.deepEqual(filtered.sourceGroups, {});
    assert.equal(filtered.stats.papers, 2);
    assert.equal(filtered.stats.folders, 2);
    assert.equal(filtered.stats.questions, 3);
    assert.equal(ctx.access.filterPapersText('not json', ctx.s1, ctx.accounts), 'not json', '非 JSON 原样返回');
});

test('answerContextForPaper：仅对可见卷返回 publish 上下文', () => {
    const ctx = setup();
    const teacher = ctx.accounts.teacherOf(ctx.s1);
    assert.equal(ctx.access.answerContextForPaper(ctx.s1, teacher, 'P2').publish.answerOverride, 'allow');
    assert.equal(ctx.access.answerContextForPaper(ctx.s1, teacher, 'P1').publish.answerOverride, 'inherit');
    assert.equal(ctx.access.answerContextForPaper(ctx.s1, teacher, 'P3'), null, '未发布不可给上下文');
    assert.equal(ctx.access.answerContextForPaper(ctx.s1, teacher, 'P2-NOPE'), null);
});

test('M10（D4/D6）：学生卷树剔除教师空间根与系统组；folderPath 不暴露「教师试卷」', () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-mypapers-space-'));
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    const pub = {
        status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: 'U-t1',
        publishedByName: '张老师', publishedAt: '2027-01-02T08:00:00.000Z', version: 1,
        snapshot: { qids: ['Q1'], count: 1, exportConfig: null, takenAt: '2027-01-02T08:00:00.000Z' }
    };
    const store = {
        version: 1,
        paperTree: {
            nodes: [
                { id: 'teachers-spaces', type: 'folder', name: '教师试卷', parent: null, system: true, space: true, locked: true, order: -100 },
                { id: 'own-U-t1', type: 'folder', name: '我的试卷', parent: 'teachers-spaces', ownerId: 'U-t1', space: true, locked: true },
                { id: 'SF1', type: 'folder', name: '张老师专题', parent: 'own-U-t1' },
                { id: 'SP1', type: 'paper', name: '根下卷', parent: 'own-U-t1', ids: ['Q1'], publish: pub },
                { id: 'SP2', type: 'paper', name: '专题卷', parent: 'SF1', ids: ['Q1'], publish: pub },
                { id: 'F1', type: 'folder', name: '公共文件夹', parent: null },
                { id: 'PP1', type: 'paper', name: '公共卷', parent: 'F1', ids: ['Q1'], publish: pub }
            ]
        }
    };
    fs.writeFileSync(path.join(dir, 'papers.json'), `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    const accounts = createFakeAccounts();
    const access = createPapersAccess({ dataRoot, log: () => {} });
    const s1 = accounts.getById('U-s1');

    const raw = fs.readFileSync(path.join(dir, 'papers.json'), 'utf8');
    const filtered = JSON.parse(access.filterPapersText(JSON.stringify({ ok: true, ...JSON.parse(raw) }), s1, accounts));
    const ids = filtered.paperTree.nodes.map((n) => n.id).sort();
    assert.deepEqual(ids, ['F1', 'PP1', 'SF1', 'SP1', 'SP2'], '不含教师试卷组与 own-U-t1 空间根；保留公共文件夹与教师子文件夹');
    assert.equal(filtered.paperTree.nodes.some((n) => n.id.startsWith('own-') || n.id === 'teachers-spaces'), false);
    const sp1 = filtered.paperTree.nodes.find((n) => n.id === 'SP1');
    const sp2 = filtered.paperTree.nodes.find((n) => n.id === 'SP2');
    const sf1 = filtered.paperTree.nodes.find((n) => n.id === 'SF1');
    assert.equal(sp1.parent, null, '空间根下的试卷 parent 提为 null');
    assert.equal(sf1.parent, null, '空间根下的子文件夹 parent 提为 null');
    assert.equal(sp2.parent, 'SF1', '子文件夹内的试卷保留父子关系');
    assert.equal(filtered.paperTree.nodes.find((n) => n.id === 'PP1').parent, 'F1', '公共卷沿公共文件夹');
    assert.equal(JSON.stringify(filtered).includes('教师试卷'), false, '响应不含「教师试卷」');
    assert.equal(JSON.stringify(filtered).includes('own-U-t1'), false, '响应不含空间根 id');

    const list = access.listMyPapers(s1, accounts);
    const rootPaper = list.find((i) => i.paperId === 'SP1');
    const subPaper = list.find((i) => i.paperId === 'SP2');
    const publicPaper = list.find((i) => i.paperId === 'PP1');
    assert.equal(rootPaper.folderPath, '', '空间根下试卷 folderPath 为空（不暴露我/教师试卷）');
    assert.equal(subPaper.folderPath, '张老师专题', '子文件夹路径跳过空间根与系统组');
    assert.equal(publicPaper.folderPath, '公共文件夹');
    assert.equal(access.getMyPaper(s1, accounts, 'SP1').paper.folderPath, '');
});
