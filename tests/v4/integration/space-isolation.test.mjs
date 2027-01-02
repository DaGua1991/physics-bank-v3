/**
 * M8 集成：教师个人空间隔离（四视角：管理员 / 教师A / 教师B / 学生）。
 * 覆盖：空间根自动创建、读过滤（教师/管理员/学生）、写守卫（建节点/PATCH/DELETE/复制/排序/导入）、
 *       锁定根保护（教师+管理员）、发布归属、试卷收藏按人隔离与不复制节点、/me/space、审计。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

const papersFile = (server) => path.join(server.dataRoot, '工具箱', '试卷', 'papers.json');
const readPapers = (server) => JSON.parse(fs.readFileSync(papersFile(server), 'utf8'));

test('M8 教师空间隔离：读写归属 / 锁定根 / 复制 / 发布 / 试卷收藏 / 读过滤', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student, teacherId } = await seedUsers(server);

        // 第二位教师（王老师）+ 其学生
        const t2Res = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'teacher_02', displayName: '王老师', role: 'teacher', initialPassword: 'Teacher12345' }
        });
        assert.equal(t2Res.status, 201, t2Res.text.slice(0, 200));
        const teacher2Id = t2Res.json.data.id;
        const teacher2 = await server.loginAndChangePassword('teacher_02', 'Teacher12345', 'TeacherNew12345');
        const s2Res = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'student_02', displayName: '赵同学', role: 'student', teacherId: teacher2Id, initialPassword: 'Student12345' }
        });
        assert.equal(s2Res.status, 201);

        const own1 = `own-${teacherId}`;
        const own2 = `own-${teacher2Id}`;

        // —— 0) 建号即建空间根；系统组「教师试卷」+ 根挂组下（name/locked/ownerId/parent）正确，无重复 ——
        let disk = readPapers(server);
        const groupNode = disk.paperTree.nodes.find((n) => n.id === 'teachers-spaces');
        assert.ok(groupNode, '应创建系统组 teachers-spaces');
        assert.equal(groupNode.type, 'folder');
        assert.equal(groupNode.name, '教师试卷');
        assert.equal(groupNode.parent, null);
        assert.equal(groupNode.space, true);
        assert.equal(groupNode.locked, true);
        assert.equal(groupNode.system, true);
        const roots = disk.paperTree.nodes.filter((n) => String(n.id ?? '').startsWith('own-'));
        assert.deepEqual(roots.map((n) => n.id).sort(), [own1, own2].sort(), '每位教师恰好一个空间根');
        for (const root of roots) {
            assert.equal(root.type, 'folder');
            assert.equal(root.name, '我的试卷');
            assert.equal(root.locked, true);
            assert.equal(root.parent, 'teachers-spaces', '空间根必须挂在「教师试卷」组下');
            assert.ok(root.ownerId);
        }

        // 公共域树：文件夹 + 未发布公共卷 + 已发布（指定学生为空 → 学生不可见）
        disk.paperTree.nodes.push(
            { id: 'PF', type: 'folder', name: '公共文件夹', parent: null },
            { id: 'PUBP', type: 'paper', name: '公共精品卷', parent: 'PF', ids: ['TST-2027-0001'] },
            {
                id: 'PUBC', type: 'paper', name: '已发布公共卷', parent: 'PF', ids: ['TST-2027-0002'],
                publish: {
                    status: 'published', audience: 'student_ids', studentIds: [], answerOverride: 'inherit',
                    publishedBy: admin.user.id, publishedByName: '管理员', publishedAt: '2027-01-02T00:00:00.000Z',
                    version: 1, snapshot: { qids: ['TST-2027-0002'], count: 1, exportConfig: null, takenAt: '2027-01-02T00:00:00.000Z' }
                }
            }
        );
        fs.writeFileSync(papersFile(server), JSON.stringify(disk, null, 2));

        // —— 1) 读过滤 ——
        const treeT1 = await server.request('GET', '/physics-bank-v2/papers', { cookie: teacher.cookie });
        assert.equal(treeT1.status, 200);
        const t1Nodes = treeT1.json.paperTree.nodes;
        const t1Ids = t1Nodes.map((n) => n.id);
        assert.ok(t1Ids.includes(own1), '教师A 可见自己的空间根');
        assert.equal(t1Ids.includes(own2), false, '教师A 看不到教师B 的空间根');
        assert.equal(t1Ids.includes('teachers-spaces'), false, '教师A 看不到「教师试卷」系统组');
        assert.ok(t1Ids.includes('PF') && t1Ids.includes('PUBP'), '公共域对教师可见');
        const t1Root = t1Nodes.find((n) => n.id === own1);
        assert.equal(t1Root.space, true);
        assert.equal(t1Root.locked, true);
        assert.equal(t1Root.parent, null, '教师视图本人空间根提到顶层');
        assert.equal(t1Root._pb4Writable, false, '锁定根不可写');
        assert.equal(t1Root._pb4Target, true, '本人根可作为落点');
        assert.equal(t1Nodes.find((n) => n.id === 'PF')._pb4Writable, false, '公共域对教师只读');
        assert.equal(t1Nodes.find((n) => n.id === 'PUBP')._pb4Writable, false);

        const treeAdmin = await server.request('GET', '/physics-bank-v2/papers', { cookie: admin.cookie });
        const aNodes = treeAdmin.json.paperTree.nodes;
        const aGroup = aNodes.find((n) => n.id === 'teachers-spaces');
        assert.ok(aGroup, '管理员可见「教师试卷」系统组');
        assert.equal(aGroup._pb4Writable, false);
        assert.equal(aGroup._pb4Target, false, '系统组不可作为落点');
        const aOwners = Object.fromEntries(aNodes.filter((n) => String(n.id ?? '').startsWith('own-')).map((n) => [n.id, n._pb4OwnerName]));
        assert.equal(aOwners[own1], '张老师', '管理员可见教师空间并标注所有者');
        assert.equal(aOwners[own2], '王老师');
        const aRoot1 = aNodes.find((n) => n.id === own1);
        assert.equal(aRoot1.parent, 'teachers-spaces', '管理员视图：空间根挂在系统组下');
        assert.equal(aRoot1._pb4Writable, false, '锁定根管理员也不可改');
        assert.equal(aRoot1._pb4Target, false, '锁定根不作为落点');
        assert.equal(aRoot1.ownerId, teacherId);

        const treeStudent = await server.request('GET', '/physics-bank-v2/papers', { cookie: student.cookie });
        assert.equal(treeStudent.status, 200);
        assert.deepEqual(treeStudent.json.paperTree.nodes, [], '学生不可见任何空间根/未发布卷');
        const treeStudent2 = await server.request('GET', '/physics-bank-v2/papers', { cookie: (await server.loginAndChangePassword('student_02', 'Student12345', 'StudentNew12345')).cookie });
        assert.deepEqual(treeStudent2.json.paperTree.nodes, [], '教师B 的学生同样看不到空间根');

        // —— 2) 教师A 写：落点自动改写到本人空间根 ——
        const mk1 = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { type: 'paper', name: '张老师卷', ids: ['TST-2027-0001'] }
        });
        assert.equal(mk1.status, 200, mk1.text.slice(0, 200));
        assert.equal(mk1.json.node.parent, own1, '未指定 parent → 落到「我的试卷」根');
        const paper1Id = mk1.json.node.id;

        const mkFolder = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { type: 'folder', name: '第一次月考', parent: own1 }
        });
        assert.equal(mkFolder.status, 200, mkFolder.text.slice(0, 200));
        const subFolderId = mkFolder.json.node.id;

        const mkInside = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { type: 'paper', name: '月考题', parent: subFolderId, ids: ['TST-2027-0002'] }
        });
        assert.equal(mkInside.status, 200, mkInside.text.slice(0, 200));

        // 在公共域文件夹里建 → 403
        const mkPublic = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { type: 'paper', name: '越权卷', parent: 'PF' }
        });
        assert.equal(mkPublic.status, 403);
        assert.equal(mkPublic.json.code, 'OUT_OF_SPACE');

        // 改/删公共域节点 → 403
        const patchPublic = await server.request('PATCH', '/physics-bank-v2/papers/nodes/PF', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { name: '被老师改名' }
        });
        assert.equal(patchPublic.status, 403);
        assert.equal(patchPublic.json.code, 'OUT_OF_SPACE');
        const delPublic = await server.request('DELETE', '/physics-bank-v2/papers/nodes/PUBP', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(delPublic.status, 403);
        assert.equal(delPublic.json.code, 'OUT_OF_SPACE');
        assert.equal(readPapers(server).paperTree.nodes.find((n) => n.id === 'PF').name, '公共文件夹', '公共节点未被改动');

        // 锁定根：教师不可改名/移动/删除
        const patchRoot = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${own1}`, {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { name: '改名试试' }
        });
        assert.equal(patchRoot.status, 403);
        assert.equal(patchRoot.json.code, 'SPACE_ROOT_LOCKED');
        const delRoot = await server.request('DELETE', `/physics-bank-v2/papers/nodes/${own1}?cascade=1`, { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(delRoot.status, 403);
        assert.equal(delRoot.json.code, 'SPACE_ROOT_LOCKED');

        // 教师B 改/删教师A 的卷 → 403
        const t2Patch = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${paper1Id}`, {
            cookie: teacher2.cookie, csrf: teacher2.csrf, body: { name: '王老师改' }
        });
        assert.equal(t2Patch.status, 403);
        assert.equal(t2Patch.json.code, 'OUT_OF_SPACE');

        // 教师A 正常改名/移动自己的卷
        const renameOwn = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${paper1Id}`, {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { name: '张老师卷（改名）', parent: subFolderId }
        });
        assert.equal(renameOwn.status, 200, renameOwn.text.slice(0, 200));
        assert.equal(renameOwn.json.node.name, '张老师卷（改名）');
        assert.equal(renameOwn.json.node.parent, subFolderId);

        // 把 parent 置空 → 回到空间根（不是公共根）
        const moveToNull = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${paper1Id}`, {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { parent: null }
        });
        assert.equal(moveToNull.status, 200, moveToNull.text.slice(0, 200));
        assert.equal(moveToNull.json.node.parent, own1, 'parent:null 改写到本人空间根');

        // 复制公共卷 → 副本落本人根，且不带 publish
        const copyPublic = await server.request('POST', '/physics-bank-v2/papers/nodes/PUBC/copy', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: {}
        });
        assert.equal(copyPublic.status, 200, copyPublic.text.slice(0, 200));
        assert.equal(copyPublic.json.node.parent, own1);
        const copiedId = copyPublic.json.node.id;
        const copiedNode = readPapers(server).paperTree.nodes.find((n) => n.id === copiedId);
        assert.equal('publish' in copiedNode, false, '复制的卷不带发布记录');

        // 教师B 在自己空间建卷；教师A 复制教师B 的卷 → 403
        const t2Paper = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: teacher2.cookie, csrf: teacher2.csrf, body: { type: 'paper', name: '王老师卷', ids: ['TST-2027-0001'] }
        });
        assert.equal(t2Paper.status, 200);
        const t2PaperId = t2Paper.json.node.id;
        assert.equal(t2Paper.json.node.parent, own2);
        const copyOther = await server.request('POST', `/physics-bank-v2/papers/nodes/${t2PaperId}/copy`, {
            cookie: teacher.cookie, csrf: teacher.csrf, body: {}
        });
        assert.equal(copyOther.status, 403);
        assert.equal(copyOther.json.code, 'OUT_OF_SPACE');

        // reorder：只接受本人空间节点
        const reorder = await server.request('POST', '/physics-bank-v2/papers/reorder', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { items: [{ id: 'PF', order: 99 }, { id: paper1Id, order: 1 }] }
        });
        assert.equal(reorder.status, 200, reorder.text.slice(0, 200));
        assert.equal(reorder.json.updated, 1, '仅本人空间节点被排序');
        assert.equal(readPapers(server).paperTree.nodes.find((n) => n.id === 'PF').order, undefined, '公共节点 order 未被改动');

        // import-exports：教师 403
        const imp = await server.request('POST', '/physics-bank-v2/papers/import-exports', { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
        assert.equal(imp.status, 403);
        assert.equal(imp.json.code, 'TEACHER_IMPORT_DISABLED');

        // —— 3) 管理员：可管理教师空间内容，但锁定根不可改删复制 ——
        const adminPatchRoot = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${own1}`, {
            cookie: admin.cookie, csrf: admin.csrf, body: { name: '管理员改名' }
        });
        assert.equal(adminPatchRoot.status, 403);
        assert.equal(adminPatchRoot.json.code, 'SPACE_ROOT_LOCKED');
        const adminDelRoot = await server.request('DELETE', `/physics-bank-v2/papers/nodes/${own1}`, { cookie: admin.cookie, csrf: admin.csrf });
        assert.equal(adminDelRoot.status, 403);
        assert.equal(adminDelRoot.json.code, 'SPACE_ROOT_LOCKED');
        const adminCopyRoot = await server.request('POST', `/physics-bank-v2/papers/nodes/${own1}/copy`, { cookie: admin.cookie, csrf: admin.csrf, body: {} });
        assert.equal(adminCopyRoot.status, 403);
        assert.equal(adminCopyRoot.json.code, 'SPACE_ROOT_LOCKED');
        const adminPatchT1Paper = await server.request('PATCH', `/physics-bank-v2/papers/nodes/${paper1Id}`, {
            cookie: admin.cookie, csrf: admin.csrf, body: { note: '管理员批注' }
        });
        assert.equal(adminPatchT1Paper.status, 200, adminPatchT1Paper.text.slice(0, 200));
        const adminPatchPublic = await server.request('PATCH', '/physics-bank-v2/papers/nodes/PF', {
            cookie: admin.cookie, csrf: admin.csrf, body: { name: '公共文件夹（管理员改名）' }
        });
        assert.equal(adminPatchPublic.status, 200);

        // M9：管理员也不得在「教师试卷」系统组里新建/移动/复制
        const adminCreateInGroup = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: admin.cookie, csrf: admin.csrf, body: { type: 'folder', name: '乱放', parent: 'teachers-spaces' }
        });
        assert.equal(adminCreateInGroup.status, 403);
        assert.equal(adminCreateInGroup.json.code, 'SYSTEM_FOLDER_LOCKED');
        const adminMoveToGroup = await server.request('PATCH', '/physics-bank-v2/papers/nodes/PUBP', {
            cookie: admin.cookie, csrf: admin.csrf, body: { parent: 'teachers-spaces' }
        });
        assert.equal(adminMoveToGroup.status, 403);
        assert.equal(adminMoveToGroup.json.code, 'SYSTEM_FOLDER_LOCKED');
        const adminCopyToGroup = await server.request('POST', '/physics-bank-v2/papers/nodes/PUBP/copy', {
            cookie: admin.cookie, csrf: admin.csrf, body: { parent: 'teachers-spaces' }
        });
        assert.equal(adminCopyToGroup.status, 403);
        assert.equal(adminCopyToGroup.json.code, 'SYSTEM_FOLDER_LOCKED');

        // —— 4) 发布归属 ——
        const pubPublic = await server.request('POST', '/physics-bank-v4/papers/PUBP/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(pubPublic.status, 403, pubPublic.text.slice(0, 200));
        assert.equal(pubPublic.json.error.code, 'OUT_OF_SPACE');
        const pubOwn = await server.request('POST', `/physics-bank-v4/papers/${paper1Id}/publish`, {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(pubOwn.status, 200, pubOwn.text.slice(0, 200));
        assert.equal(pubOwn.json.data.publish.publishedBy, teacherId);
        const t2PatchPub = await server.request('PATCH', `/physics-bank-v4/papers/${paper1Id}/publish`, {
            cookie: teacher2.cookie, csrf: teacher2.csrf, body: { answerOverride: 'allow' }
        });
        assert.equal(t2PatchPub.status, 403);
        assert.equal(t2PatchPub.json.error.code, 'NOT_PUBLISHER');

        // M10（D6）：学生可见已发布卷，但教师空间根/系统组均不下发；根下试卷 parent 提为 null
        const treeStudentPub = await server.request('GET', '/physics-bank-v2/papers', { cookie: student.cookie });
        const sNodesPub = treeStudentPub.json.paperTree.nodes;
        const sIds = sNodesPub.map((n) => n.id);
        assert.ok(sIds.includes(paper1Id), '学生可见已发布卷');
        assert.equal(sIds.includes(own1), false, '学生看不到教师空间根');
        assert.equal(sIds.some((id) => String(id).startsWith('own-')), false, '学生响应不含 own-* 空间根');
        assert.equal(sIds.includes('teachers-spaces'), false, '学生看不到系统组');
        assert.equal(treeStudentPub.text.includes('教师试卷'), false, '学生响应不含「教师试卷」');
        assert.equal(treeStudentPub.text.includes(own1), false, '学生响应不含空间根 id');
        assert.equal(sNodesPub.find((n) => n.id === paper1Id).parent, null, '根下试卷 parent 提到顶层');
        for (const n of sNodesPub) {
            assert.equal('ownerId' in n, false, '学生视图不暴露 ownerId');
            assert.equal('space' in n, false);
            assert.equal('locked' in n, false);
            assert.equal('_pb4Writable' in n, false);
        }

        // —— 5) 试卷收藏：按人隔离、只存引用不增节点 ——
        const nodesBeforeFav = readPapers(server).paperTree.nodes.length;

        const putPub = await server.request('PUT', '/physics-bank-v4/me/paper-favorites/PUBP', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(putPub.status, 204);
        const putOwn = await server.request('PUT', `/physics-bank-v4/me/paper-favorites/${paper1Id}`, { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(putOwn.status, 204);
        const putDup = await server.request('PUT', '/physics-bank-v4/me/paper-favorites/PUBP', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(putDup.status, 204, '重复收藏幂等');

        const favT1 = await server.request('GET', '/physics-bank-v4/me/paper-favorites', { cookie: teacher.cookie });
        assert.equal(favT1.status, 200, favT1.text.slice(0, 200));
        assert.equal(favT1.json.data.total, 2);
        const itemPub = favT1.json.data.items.find((it) => it.paperId === 'PUBP');
        const itemOwn = favT1.json.data.items.find((it) => it.paperId === paper1Id);
        assert.ok(itemPub && itemOwn);
        assert.equal(itemPub.origin, 'public');
        assert.equal(itemPub.mine, false);
        assert.equal(itemPub.writable, false);
        assert.equal(itemPub.published, false);
        assert.equal(itemOwn.origin, 'space');
        assert.equal(itemOwn.mine, true);
        assert.equal(itemOwn.writable, true);
        assert.equal(itemOwn.published, true);
        assert.equal(itemOwn.publisherName, '张老师');
        assert.ok(itemOwn.folderPath.includes('我的试卷'), 'folderPath 含空间根名');
        assert.equal(itemOwn.folderPath.includes('教师试卷'), false, 'folderPath 不暴露隐藏系统组名');

        const idsT1 = await server.request('GET', '/physics-bank-v4/me/paper-favorites?idsOnly=1', { cookie: teacher.cookie });
        assert.deepEqual(idsT1.json.data.ids.sort(), [paper1Id, 'PUBP'].sort());

        // 教师B：列表为空，收藏教师A 的卷 → 404；收藏公共卷 OK
        const favT2 = await server.request('GET', '/physics-bank-v4/me/paper-favorites', { cookie: teacher2.cookie });
        assert.equal(favT2.json.data.total, 0, '教师B 看不到教师A 的收藏');
        const t2FavOther = await server.request('PUT', `/physics-bank-v4/me/paper-favorites/${paper1Id}`, { cookie: teacher2.cookie, csrf: teacher2.csrf });
        assert.equal(t2FavOther.status, 404, '他人空间卷不可见 → 404');
        assert.equal(t2FavOther.json.error.code, 'PAPER_NOT_FOUND');
        const t2FavPub = await server.request('PUT', '/physics-bank-v4/me/paper-favorites/PUBP', { cookie: teacher2.cookie, csrf: teacher2.csrf });
        assert.equal(t2FavPub.status, 204);

        // 管理员：可收藏任意卷
        const aFav = await server.request('PUT', `/physics-bank-v4/me/paper-favorites/${paper1Id}`, { cookie: admin.cookie, csrf: admin.csrf });
        assert.equal(aFav.status, 204);
        const favAdmin = await server.request('GET', '/physics-bank-v4/me/paper-favorites', { cookie: admin.cookie });
        assert.equal(favAdmin.json.data.total, 1);
        assert.equal(favAdmin.json.data.items[0].mine, false);
        assert.equal(favAdmin.json.data.items[0].writable, true, '管理员可管理教师空间的卷');

        // 学生：403（策略 AT）
        const favStudent = await server.request('GET', '/physics-bank-v4/me/paper-favorites', { cookie: student.cookie });
        assert.equal(favStudent.status, 403);
        const putStudent = await server.request('PUT', '/physics-bank-v4/me/paper-favorites/PUBP', { cookie: student.cookie, csrf: student.csrf });
        assert.equal(putStudent.status, 403);

        // 不复制节点：papers.json 节点数不变
        assert.equal(readPapers(server).paperTree.nodes.length, nodesBeforeFav, '收藏不增删 papers.json 节点');

        // 收藏文件按用户分文件
        const favFile1 = path.join(server.stateDir, 'personal', teacherId, 'paper-favorites.json');
        const favFile2 = path.join(server.stateDir, 'personal', teacher2Id, 'paper-favorites.json');
        assert.equal(fs.existsSync(favFile1), true);
        assert.equal(fs.existsSync(favFile2), true);
        assert.equal(JSON.parse(fs.readFileSync(favFile1, 'utf8')).items.length, 2);
        assert.equal(JSON.parse(fs.readFileSync(favFile2, 'utf8')).items.length, 1);

        // 取消收藏（幂等；不存在的卷 404）
        const del1 = await server.request('DELETE', `/physics-bank-v4/me/paper-favorites/${paper1Id}`, { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(del1.status, 204);
        const delAgain = await server.request('DELETE', `/physics-bank-v4/me/paper-favorites/${paper1Id}`, { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(delAgain.status, 204);
        const delMissing = await server.request('DELETE', '/physics-bank-v4/me/paper-favorites/NOPE', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(delMissing.status, 404);
        const favT1After = await server.request('GET', '/physics-bank-v4/me/paper-favorites', { cookie: teacher.cookie });
        assert.deepEqual(favT1After.json.data.items.map((it) => it.paperId), ['PUBP']);

        // 管理员删掉教师A 收藏的一卷 → 列表归 missing，不报错
        const adminDelCopied = await server.request('DELETE', `/physics-bank-v2/papers/nodes/${copiedId}`, { cookie: admin.cookie, csrf: admin.csrf });
        assert.equal(adminDelCopied.status, 200);

        // —— 6) /me/space ——
        const spT1 = await server.request('GET', '/physics-bank-v4/me/space', { cookie: teacher.cookie });
        assert.equal(spT1.status, 200);
        assert.equal(spT1.json.data.role, 'teacher');
        assert.equal(spT1.json.data.space.rootId, own1);
        assert.equal(spT1.json.data.space.name, '我的试卷');
        assert.ok(spT1.json.data.space.papers >= 2, '空间内试卷计数（张老师卷 + 月考题）');
        assert.ok(spT1.json.data.space.folders >= 1);
        const spAdmin = await server.request('GET', '/physics-bank-v4/me/space', { cookie: admin.cookie });
        assert.equal(spAdmin.json.data.role, 'admin');
        assert.equal(spAdmin.json.data.space, null);
        assert.equal((await server.request('GET', '/physics-bank-v4/me/space', { cookie: student.cookie })).status, 403);

        // —— 7) 审计：越权拒绝、收藏、空间根初始化 ——
        const auditDir = path.join(server.stateDir, 'audit');
        const auditText = fs.readdirSync(auditDir).filter((n) => n.endsWith('.jsonl'))
            .map((n) => fs.readFileSync(path.join(auditDir, n), 'utf8')).join('');
        for (const needle of ['space:OUT_OF_SPACE', 'space:SPACE_ROOT_LOCKED', '"action":"favorite.paper.add"', '"action":"favorite.paper.remove"', '"action":"paper.space.init"']) {
            assert.ok(auditText.includes(needle), `审计应包含 ${needle}`);
        }
    } finally {
        await server.close();
    }
});
