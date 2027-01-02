/**
 * 教师个人空间（M8）：纯函数 · 归属与锁定语义（无 IO）。
 *
 * 数据模型：
 *   - 教师空间根 = papers.json 里一个文件夹节点：{ id:'own-<uid>', type:'folder',
 *     name:'我的试卷', parent:null, ownerId:'<uid>', space:true, locked:true, order:-100 }
 *   - 归属判定：沿 parent 上溯遇到第一个带 ownerId 的节点 → 该 uid；否则公共域（null）。
 *   - 锁定语义：space 根（space && locked）不可改名/移动/删除（教师与管理员都不行）。
 *   - 可写判定：
 *       管理员：非锁定根 → 可写（含各教师空间内节点）
 *       教师：归属 === 自己 且 非锁定根 → 可写
 */
export const SPACE_ROOT_PREFIX = 'own-';
export const SPACE_ROOT_NAME = '我的试卷';
export const SPACE_ROOT_ORDER = -100;
/** 教师试卷系统组（M9）：所有教师空间根的父节点；锁定、系统级，非管理员不可见。 */
export const TEACHERS_GROUP_ID = 'teachers-spaces';
export const TEACHERS_GROUP_NAME = '教师试卷';
export const TEACHERS_GROUP_ORDER = -100;

export function isSystemGroup(node) {
    return Boolean(node && node.type === 'folder' && node.system === true);
}

export function spaceRootIdOf(uid) {
    return `${SPACE_ROOT_PREFIX}${uid}`;
}

export function isSpaceRoot(node) {
    return Boolean(node && node.type === 'folder' && node.space === true);
}

export function isLockedSpaceRoot(node) {
    return Boolean(node && node.type === 'folder' && node.space === true && node.locked === true);
}

export function toNodeMap(nodes) {
    if (nodes instanceof Map) return nodes;
    const map = new Map();
    for (const node of Array.isArray(nodes) ? nodes : []) {
        if (node && typeof node.id === 'string') map.set(node.id, node);
    }
    return map;
}

/** 归属：沿 parent 上溯遇到第一个 ownerId 的节点；无 → null（公共域）。 */
export function ownerIdOfNode(nodes, node) {
    if (!node || typeof node !== 'object') return null;
    const byId = toNodeMap(nodes);
    let cur = node;
    let guard = 0;
    while (cur && guard < 64) {
        if (typeof cur.ownerId === 'string' && cur.ownerId !== '') return cur.ownerId;
        cur = cur.parent ? (byId.get(cur.parent) ?? null) : null;
        guard += 1;
    }
    return null;
}

export function isInSpaceOf(nodes, node, uid) {
    return uid !== null && uid !== undefined && ownerIdOfNode(nodes, node) === uid;
}

/** 节点是否在 rootId 子树内（含自身）。 */
export function isInSubtree(nodes, node, rootId) {
    if (!node || !rootId) return false;
    const byId = toNodeMap(nodes);
    let cur = node;
    let guard = 0;
    while (cur && guard < 64) {
        if (cur.id === rootId) return true;
        cur = cur.parent ? (byId.get(cur.parent) ?? null) : null;
        guard += 1;
    }
    return false;
}

/** rootId 子树内全部节点（含 root 自身）。 */
export function subtreeOf(nodes, rootId) {
    const out = [];
    for (const node of Array.isArray(nodes) ? nodes : []) {
        if (node && isInSubtree(nodes, node, rootId)) out.push(node);
    }
    return out;
}

/** 教师可写：归属本人 且 非锁定根。 */
export function teacherCanWriteNode(nodes, node, uid) {
    if (!node) return false;
    if (isLockedSpaceRoot(node)) return false;
    return ownerIdOfNode(nodes, node) === uid;
}

/** 管理员可写：除锁定根外均可（含教师空间内节点）。 */
export function adminCanWriteNode(node) {
    if (!node) return false;
    return !isLockedSpaceRoot(node);
}

/** 节点所在文件夹路径（不含自身名），与 M4 学生列表口径一致。 */
export function folderPathOf(nodes, node) {
    const byId = toNodeMap(nodes);
    const parts = [];
    let cur = node && node.parent ? (byId.get(node.parent) ?? null) : null;
    let guard = 0;
    while (cur && guard < 32) {
        // M10（D4）：隐藏系统组（「教师试卷」）不出现在路径里
        if (cur.system !== true && cur.name) parts.unshift(String(cur.name));
        cur = cur.parent ? (byId.get(cur.parent) ?? null) : null;
        guard += 1;
    }
    return parts.join(' / ');
}
