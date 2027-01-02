/**
 * 教师个人空间存储（M8 · W0）：空间根创建/迁移 sweep、教师视角读过滤。
 *
 * 约定：
 *   - 根节点 id 固定 `own-<uid>`，幂等创建（已存在直接返回）。
 *   - 写入只在「v4 启动 sweep」与「管理员新建教师账号」时发生；运行期读/写校验不隐式建根
 *     （写守卫在根缺失时的兜底由 scope 调用 ensureFor，仍走同一 papersStore 互斥）。
 *   - 读过滤：教师 = 公共域 + 本人空间子树，且剔除其他教师空间；管理员 = 全量 + 标注；
 *     教师/管理员节点都追加 `_pb4Writable`（前端钩子据此显隐写按钮，服务端守卫才是真防线）。
 */
import {
    SPACE_ROOT_NAME, SPACE_ROOT_ORDER, TEACHERS_GROUP_ID, TEACHERS_GROUP_NAME, TEACHERS_GROUP_ORDER,
    isLockedSpaceRoot, isSpaceRoot, isSystemGroup, ownerIdOfNode, spaceRootIdOf
} from './space.mjs';

export function createSpaceStore({ papersStore, accounts, audit = null, log = () => {}, now = () => new Date() }) {
    function isoNow() {
        return now().toISOString();
    }

    /** 组节点写入（调用方必须已持有 papersStore.run 互斥）；返回是否新建。 */
    function ensureGroupNode(nodes, stamp) {
        const existing = nodes.find((node) => node && node.id === TEACHERS_GROUP_ID);
        if (existing) {
            if (existing.type !== 'folder') throw new Error(`系统组节点 id 冲突：${TEACHERS_GROUP_ID} 已存在且不是文件夹`);
            return false;
        }
        nodes.push({
            id: TEACHERS_GROUP_ID, type: 'folder', name: TEACHERS_GROUP_NAME, parent: null,
            space: true, locked: true, system: true, order: TEACHERS_GROUP_ORDER,
            createdAt: stamp, updatedAt: stamp
        });
        return true;
    }

    /** 幂等确保系统组「教师试卷」存在（无教师但仍有空间根时也用）。 */
    async function ensureGroup() {
        return papersStore.run(() => {
            const store = papersStore.readStoreStrict();
            const stamp = isoNow();
            const created = ensureGroupNode(store.paperTree.nodes, stamp);
            if (!created) return { created: false };
            papersStore.writeStoreChecked(store);
            if (audit && typeof audit.write === 'function') {
                audit.write({
                    actorId: null, actorRole: 'system', action: 'paper.space.group.init',
                    targetType: 'paper_space', targetId: TEACHERS_GROUP_ID,
                    summary: `创建系统分组「${TEACHERS_GROUP_NAME}」`, result: 'ok'
                });
            }
            return { created: true };
        });
    }

    /**
     * 幂等创建某教师的「我的试卷」锁定根（挂在「教师试卷」系统组下）。
     * 旧数据（rc.4 时根挂在根层）在此迁移 parent → teachers-spaces（同一次互斥写）。
     */
    async function ensureFor(user) {
        if (!user || user.role !== 'teacher' || !user.id) return null;
        const rootId = spaceRootIdOf(user.id);
        return papersStore.run(() => {
            const store = papersStore.readStoreStrict();
            const nodes = store.paperTree.nodes;
            const stamp = isoNow();
            let changed = false;
            const groupCreated = ensureGroupNode(nodes, stamp);
            if (groupCreated) {
                changed = true;
                if (audit && typeof audit.write === 'function') {
                    audit.write({
                        actorId: null, actorRole: 'system', action: 'paper.space.group.init',
                        targetType: 'paper_space', targetId: TEACHERS_GROUP_ID,
                        summary: `创建系统分组「${TEACHERS_GROUP_NAME}」`, result: 'ok'
                    });
                }
            }
            const existing = nodes.find((node) => node && node.id === rootId);
            if (existing) {
                if (existing.type !== 'folder') throw new Error(`空间根节点 id 冲突：${rootId} 已存在且不是文件夹`);
                if (existing.parent !== TEACHERS_GROUP_ID) {
                    existing.parent = TEACHERS_GROUP_ID;
                    if (existing.space !== true) existing.space = true;
                    if (existing.locked !== true) existing.locked = true;
                    if (!existing.ownerId) existing.ownerId = user.id;
                    existing.updatedAt = stamp;
                    changed = true;
                    if (audit && typeof audit.write === 'function') {
                        audit.write({
                            actorId: null, actorRole: 'system', action: 'paper.space.grouped',
                            targetType: 'paper_space', targetId: rootId,
                            summary: `空间根归入「${TEACHERS_GROUP_NAME}」`, result: 'ok'
                        });
                    }
                }
                if (changed) papersStore.writeStoreChecked(store);
                return { node: existing, created: false };
            }
            const node = {
                id: rootId, type: 'folder', name: SPACE_ROOT_NAME, parent: TEACHERS_GROUP_ID,
                ownerId: user.id, space: true, locked: true,
                createdAt: stamp, updatedAt: stamp, order: SPACE_ROOT_ORDER
            };
            nodes.push(node);
            papersStore.writeStoreChecked(store);
            if (audit && typeof audit.write === 'function') {
                audit.write({
                    actorId: null, actorRole: 'system', action: 'paper.space.init',
                    targetType: 'paper_space', targetId: rootId,
                    summary: `创建教师空间根「${SPACE_ROOT_NAME}」：${user.displayName || user.username}（${user.id}）`,
                    result: 'ok'
                });
            }
            return { node, created: true };
        });
    }

    async function ensureRootId(user) {
        const result = await ensureFor(user);
        return result ? result.node.id : null;
    }

    /** 启动 sweep：为所有教师补齐空间根/归组（幂等；单个失败不影响其余与启动）。 */
    async function sweep() {
        let created = 0;
        let existing = 0;
        let failed = 0;
        let teachers = [];
        try {
            teachers = accounts.list({ role: 'teacher' });
        } catch (error) {
            log(`[v4-space] 读取教师列表失败：${String(error?.message ?? error)}`);
            return { created, existing, failed: 1 };
        }
        // 即使没有教师，只要盘上已有空间根（教师被删除）也确保系统组存在
        const hasSpaceNodes = readNodes().some((node) => node && node.space === true);
        if (teachers.length > 0 || hasSpaceNodes) {
            try {
                const group = await ensureGroup();
                if (group.created) log(`[v4-space] 已创建系统分组「${TEACHERS_GROUP_NAME}」`);
            } catch (error) {
                failed += 1;
                log(`[v4-space] 创建系统分组失败：${String(error?.message ?? error)}`);
            }
        }
        for (const user of teachers) {
            try {
                const result = await ensureFor(user);
                if (!result) continue;
                if (result.created) created += 1;
                else existing += 1;
            } catch (error) {
                failed += 1;
                log(`[v4-space] 补空间根失败 ${user.id}: ${String(error?.message ?? error)}`);
            }
        }
        return { created, existing, failed };
    }

    function readNodes() {
        return papersStore.readNodesSafe();
    }

    function rootOf(uid) {
        const id = spaceRootIdOf(uid);
        return readNodes().find((node) => node && node.id === id) ?? null;
    }

    /** 教师空间统计（根下试卷数/文件夹数）。 */
    function countsFor(uid) {
        let papers = 0;
        let folders = 0;
        const nodes = readNodes();
        const rootId = spaceRootIdOf(uid);
        for (const node of nodes) {
            if (!node || node.id === rootId) continue;
            if (ownerIdOfNode(nodes, node) !== uid) continue;
            if (node.type === 'paper') papers += 1;
            else if (node.type === 'folder') folders += 1;
        }
        return { papers, folders };
    }

    /**
     * GET /physics-bank-v2/papers 响应过滤（教师/管理员；学生仍走 M4 的 filterPapersText）。
     * 保持响应其余字段原样，只重写 paperTree.nodes / stats。
     */
    function filterPapersResponse(text, actor) {
        if (!actor) return text;
        let parsed;
        try { parsed = JSON.parse(text); } catch { return text; }
        if (!parsed || typeof parsed !== 'object' || !parsed.paperTree || !Array.isArray(parsed.paperTree.nodes)) return text;
        const nodes = parsed.paperTree.nodes;
        const isAdmin = actor.role === 'admin';
        const uid = actor.id;
        const kept = [];
        for (const node of nodes) {
            if (!node || typeof node !== 'object') continue;
            if (!isAdmin && isSystemGroup(node)) continue; // 教师视图剔除「教师试卷」系统组
            const owner = ownerIdOfNode(nodes, node);
            if (!isAdmin && owner !== null && owner !== uid) continue;
            const locked = isLockedSpaceRoot(node);
            const copy = {
                ...node,
                _pb4Writable: isAdmin ? !locked : (owner === uid && !locked),
                // 可否作为新建/移动/复制的落点文件夹：教师=本人空间内文件夹（含根）；管理员=除系统组外任意文件夹
                _pb4Target: node.type === 'folder' && node.system !== true && (isAdmin ? !locked : owner === uid)
            };
            if (!isAdmin && node.space === true && owner === uid && node.parent === TEACHERS_GROUP_ID) {
                copy.parent = null; // 教师视图：本人空间根提到顶层（仅响应改写，不动盘）
            }
            if (isAdmin && isSpaceRoot(node) && node.system !== true) {
                const teacher = owner ? accounts.getById(owner) : null;
                copy._pb4OwnerName = teacher ? (teacher.displayName || teacher.username || owner) : (owner || '');
            }
            kept.push(copy);
        }
        if (isAdmin) {
            // 管理员不丢节点：只替换带标注的副本，stats 维持原值
            parsed.paperTree = { ...parsed.paperTree, nodes: kept };
            return JSON.stringify(parsed);
        }
        parsed.paperTree = { ...parsed.paperTree, nodes: kept };
        const papers = kept.filter((node) => node.type === 'paper');
        const folders = kept.filter((node) => node.type === 'folder');
        const qids = new Set();
        for (const paper of papers) {
            const ids = Array.isArray(paper.publish?.snapshot?.qids)
                ? paper.publish.snapshot.qids
                : (Array.isArray(paper.ids) ? paper.ids : []);
            for (const qid of ids) qids.add(String(qid));
        }
        parsed.stats = { papers: papers.length, folders: folders.length, questions: qids.size };
        return JSON.stringify(parsed);
    }

    return {
        ensureFor, ensureRootId, ensureGroup, sweep,
        readNodes, rootOf, countsFor, filterPapersResponse
    };
}
