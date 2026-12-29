'use strict';

/**
 * 当前会话 → 工作目录。
 *
 * 会话的创建元数据（`header`）是深冻结的，里面带 `cwd`，正是我们需要的：
 * 打开"跟随当前会话工作区"后，题库落在 `<cwd>/physics-bank/`。
 *
 * 这个读法在 PLAN §4.9 落实过：`ctx.sessions.get(id).header.cwd`。
 * 拿不到一律返回 null，由调用方回落到配置里的固定目录——这里绝不抛错，
 * 因为"没有会话"是完全正常的状态（主区整页打开时就是这样）。
 */

/**
 * 读一个会话的工作目录。
 * @param ctx cordis 上下文（已注入 sessions）。
 * @param sessionId 会话 id（来自前端插槽 props，可能为空）。
 * @returns {string|null} 绝对路径；拿不到返回 null。
 */
function readSessionCwd(ctx, sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return null;

    // 这个服务是**惰性取**的（插件不声明 inject: 'sessions'，理由见 src/index.js）：
    // 声明成必需依赖的话，服务缺席会让整行插件停在 pending、apply() 永不执行，
    // 面板上只显示"宿主不可用"而没有任何报错。所以取的过程本身也要容错——
    // 没有这个服务、或它长得不一样，都只是"拿不到会话"，回落到固定题库根。
    let sessions;
    try {
        sessions = ctx?.sessions;
        if (sessions === undefined && typeof ctx?.get === 'function') sessions = ctx.get('sessions');
    } catch {
        return null;
    }
    if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') return null;

    try {
        const session = sessions.get(sessionId);
        const cwd = session?.header?.cwd;
        if (typeof cwd === 'string' && cwd !== '') return cwd;
        return null;
    } catch {
        // 会话不存在、已归档、或 id 形状不对——都当作"没有会话"。
        return null;
    }
}

module.exports = { readSessionCwd };
