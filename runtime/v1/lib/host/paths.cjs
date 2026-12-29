'use strict';

/**
 * 路径解析与「不许跑出题库根目录」的白名单。
 *
 * 题库根可由两种方式决定（见 PLAN §2.1）：
 *   - 固定目录：config.bankRoot；
 *   - 跟随当前会话工作区：`<session.header.cwd>/physics-bank`。
 *
 * 所有来自浏览器的路径参数都必须经过 `resolveInside()`：它先按最深已存在祖先
 * 做 realpath（这样 `..` 与符号链接逃逸都会在比较前被展开），再要求结果落在
 * 允许的根之内，否则抛 PathEscapeError。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 路径越界错误（机器可读 code 供路由层翻译成 400）。 */
class PathEscapeError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PathEscapeError';
        this.code = 'path-escape';
    }
}

/** 题库内相对固定目录名。 */
const DIRS = {
    inbox: 'inbox',
    inboxDone: path.join('inbox', '_done'),
    drafts: '_drafts',
    staging: '_staging',
    bank: 'bank',
    templates: 'templates',
    preview: '_preview',
    build: 'build'
};

/**
 * 题库根目录。
 * @param config 归一后的配置。
 * @param sessionCwd 当前会话的工作目录（拿不到时空）。
 * @returns {string} 绝对路径。
 */
function resolveBankRoot(config, sessionCwd) {
    if (config.followSessionWorkspace === true && typeof sessionCwd === 'string' && sessionCwd !== '') {
        return path.join(sessionCwd, 'physics-bank');
    }
    return path.resolve(config.bankRoot);
}

/**
 * 题库的目录清单。
 * @param root 题库根。
 * @returns {object} 各子目录与索引文件的绝对路径。
 */
function layout(root) {
    const at = (name) => path.join(root, name);
    return {
        root,
        inbox: at(DIRS.inbox),
        inboxDone: at(DIRS.inboxDone),
        drafts: at(DIRS.drafts),
        staging: at(DIRS.staging),
        bank: at(DIRS.bank),
        templates: at(DIRS.templates),
        preview: at(DIRS.preview),
        build: at(DIRS.build),
        indexJson: at('index.json'),
        indexCsv: at('index.csv')
    };
}

/**
 * 把路径逐段 realpath 到最深已存在的祖先，再拼回不存在的尾巴。
 * 这样「目标文件还不存在」也能安全比较，而符号链接不会绕过白名单。
 * @param target 目标路径。
 * @returns {string} 规范化后的路径。
 */
function realpathDeep(target) {
    let current = path.resolve(target);
    const rest = [];
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        rest.unshift(path.basename(current));
        current = parent;
    }
    let base;
    try {
        base = fs.realpathSync(current);
    } catch {
        base = current;
    }
    return rest.length === 0 ? base : path.join(base, ...rest);
}

/**
 * 判断 target 是否等于 root 或在其内部。
 * @param root 允许的根（应已规范化）。
 * @param target 目标（应已规范化）。
 * @returns {boolean}
 */
function isInside(root, target) {
    const rel = path.relative(root, target);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/**
 * 在根目录内解析一个路径；越界即抛错。
 * @param root 允许的根。
 * @param segments 相对路径片段（可含 `..`，会被校验而不是被信任）。
 * @returns {string} 绝对路径。
 * @throws {PathEscapeError} 越界时。
 */
function resolveInside(root, ...segments) {
    const rootReal = realpathDeep(root);
    const target = realpathDeep(path.resolve(root, ...segments));
    if (!isInside(rootReal, target)) {
        throw new PathEscapeError(`path escapes the bank root: ${segments.join('/')}`);
    }
    return target;
}

/**
 * 确保题库骨架目录存在（幂等）。
 *
 * ⚠️ **建不出来也不能抛**：题库可能在只读卷、网盘未挂载、iCloud 占位、或权限受限的位置。
 * 早先这里直接 `mkdirSync`，`EPERM` 会一路冒到路由 → **整个题库页 500**，
 * 连"看看里面有什么、能不能搜"都做不到（审计里同一类的教训：一条环境问题别拖垮整页）。
 * 现在：能建就建，建不了如实记在 `dirs.warnings` 里，**读操作照常**；
 * 真正需要写的时候，那一处会自己报错。
 *
 * @param root 题库根。
 * @returns {object} `layout()` 的结果 + `warnings`（建目录失败的原因）。
 */
function ensureLayout(root) {
    const dirs = layout(root);
    const warnings = [];
    for (const dir of [dirs.root, dirs.inbox, dirs.inboxDone, dirs.drafts, dirs.staging, dirs.bank, dirs.templates, dirs.preview, dirs.build]) {
        try {
            fs.mkdirSync(dir, { recursive: true });
        } catch (error) {
            warnings.push(`${dir}: ${error?.message ?? error}`);
        }
    }
    dirs.warnings = warnings;
    return dirs;
}

module.exports = {
    DIRS,
    PathEscapeError,
    resolveBankRoot,
    layout,
    ensureLayout,
    realpathDeep,
    isInside,
    resolveInside
};
