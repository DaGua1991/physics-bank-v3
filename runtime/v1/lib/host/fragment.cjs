'use strict';

/**
 * 片段规则：`bank/` 里的 `q.tex` **只应该是一个 `djyproblem` 环境**，
 * 环境之外不许有内容（板块标题、说明文字都不行）。
 *
 * 这条规则是用户定的，理由很实在：片段进库后就是"这一道题"的正文；板块标题
 * 标题（试卷 `\section` / 学案 `\djylanmu`）归**导出时按分组生成**。混在片段里会导致导出时重复出现一次
 * （真机验证时就是这么发现的）。
 *
 * 客户端为了给实时提醒，也有一份同样规则的实现（`src/client/gua-markdown.cjs`）。
 * 两份实现由 `test/fragment.test.mjs` 交叉比对，防止悄悄走偏——运行时它们分别在
 * 宿主与浏览器两个包里，没法共享代码。
 */

/** 去注释（我们自己的 `% >>> physics-bank figs` 标记块也是注释）。 */
function stripComments(text) {
    return String(text ?? '').replace(/^[ \t]*%.*$/gm, '');
}

/**
 * 校验片段。
 * @param tex 片段文本。
 * @returns {{ok: boolean, hasEnvironment: boolean, outside: string[]}} 不合规时列出环境外的非空行。
 */
function checkFragment(tex) {
    const text = stripComments(tex);
    const ranges = [];
    const pattern = /\\begin\{djyproblem\}(?:\[[^\]]*\])?[\s\S]*?\\end\{djyproblem\}/g;
    let match;
    while ((match = pattern.exec(text)) !== null) ranges.push([match.index, match.index + match[0].length]);

    const outside = [];
    let cursor = 0;
    for (const line of text.split('\n')) {
        const start = cursor;
        const end = cursor + line.length;
        cursor = end + 1;
        if (line.trim() === '') continue;
        if (!ranges.some(([from, to]) => start >= from && end <= to)) outside.push(line.trim());
    }

    return {
        ok: outside.length === 0 && ranges.length > 0,
        hasEnvironment: ranges.length > 0,
        outside
    };
}

/**
 * 把校验结果翻成一句能照做的话。
 * @param check checkFragment 的结果。
 * @returns {string} 错误说明。
 */
function describeViolation(check) {
    if (!check.hasEnvironment) {
        return '片段里没有 \\begin{djyproblem}…\\end{djyproblem} 环境：题库只存题目本身，请把这道题放进 djyproblem 环境里';
    }
    const lines = check.outside.slice(0, 5).map((line) => `  ${line}`).join('\n');
    const more = check.outside.length > 5 ? `\n  …还有 ${check.outside.length - 5} 行` : '';
    return [
        '片段在 djyproblem 环境之外还有内容（题库只存题目本身；板块标题在导出时按分组生成，混在片段里会重复出现）：',
        lines,
        more
    ].filter((part) => part !== '').join('\n');
}

module.exports = { checkFragment, describeViolation, stripComments };
