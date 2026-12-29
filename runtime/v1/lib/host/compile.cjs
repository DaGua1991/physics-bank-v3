/**
 * 把**导出的工程**编译成 PDF，并清理中间文件。
 *
 * 为什么要有它：导出原来只产文件，用户还得自己敲两遍 `xelatex`（还要处理交叉引用/目录，
 * 所以必须两遍）；这里把"编译两遍 → 清中间文件 → 保留 PDF"做成一步。
 *
 * 与预览的区别：预览是"一次编译出一张图"，这里是"一个工程出一份 PDF"，
 * 所以**失败时保留 .log**（用户能自己看），成功时清掉编译垃圾。
 */

const fs = require('node:fs');
const path = require('node:path');
const proc = require('./proc.cjs');

/** 编译产生的中间文件（成功清理这些；PDF 与源文件当然留着）。 */
const BYPRODUCTS = [
    '.aux', '.log', '.out', '.toc', '.lof', '.lot', '.nav', '.snm', '.vrb',
    '.bbl', '.blg', '.idx', '.ilg', '.ind', '.fls', '.fdb_latexmk', '.synctex.gz', '.xdv'
];

/** 把日志尾部裁成一小段（面板上能看，不至于刷屏）。 */
function tail(text, lines = 12) {
    return String(text ?? '').split('\n').filter((line) => line.trim() !== '').slice(-lines).join('\n');
}

/**
 * 编译一个导出工程。
 *
 * @param options.outDir 工程目录（`xelatex` 在此目录里跑）。
 * @param options.mainTex 主 tex 的**文件名**（相对 outDir）。
 * @param options.passes 编译遍数（默认 2：交叉引用/目录需要第二遍）。
 * @param options.clean 成功后是否清理中间文件（默认 true）。
 * @returns {Promise<object>} `{ ok, passes, pdf, logTail, ms, cleaned, error }`
 */
async function compileProject(options = {}) {
    const outDir = String(options.outDir ?? '');
    const mainTex = String(options.mainTex ?? '');
    const passes = Number.isFinite(options.passes) ? Number(options.passes) : 2;
    const clean = options.clean !== false;
    const tools = proc.toolchain();
    if (tools.ok !== true) {
        return { ok: false, passes: 0, pdf: null, logTail: '', ms: 0, cleaned: 0, error: `缺少编译工具：${tools.missing.join('、')}` };
    }
    if (!fs.existsSync(path.join(outDir, mainTex))) {
        return { ok: false, passes: 0, pdf: null, logTail: '', ms: 0, cleaned: 0, error: `找不到主文件：${mainTex}` };
    }

    const started = Date.now();
    let last = null;
    for (let pass = 1; pass <= passes; pass += 1) {
        last = await proc.run(tools.xelatex, [
            '-interaction=nonstopmode',
            '-halt-on-error',
            '-file-line-error',
            mainTex
        ], { cwd: outDir, timeoutMs: 120000 });
        // 第一遍即使"报错"也可能只是缺 aux；以最后一遍为准
        if (last.timedOut === true) {
            return {
                ok: false, passes: pass, pdf: null, ms: Date.now() - started, cleaned: 0,
                logTail: tail(last.stdout), error: `编译超时（第 ${pass} 遍）`
            };
        }
    }
    const pdfName = mainTex.replace(/\.tex$/i, '.pdf');
    const pdfPath = path.join(outDir, pdfName);
    const ok = last !== null && last.code === 0 && fs.existsSync(pdfPath);

    if (!ok) {
        // 失败：**保留 .log**（用户/我们都能看），把日志尾部带回去
        const logFile = path.join(outDir, mainTex.replace(/\.tex$/i, '.log'));
        const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : (last?.stdout ?? '');
        return {
            ok: false, passes, pdf: null, ms: Date.now() - started, cleaned: 0,
            logTail: tail(logText, 16),
            error: `xelatex 失败（退出码 ${last?.code ?? '未知'}）`
        };
    }

    let cleaned = 0;
    if (clean) {
        const stem = mainTex.replace(/\.tex$/i, '');
        for (const ext of BYPRODUCTS) {
            const file = path.join(outDir, stem + ext);
            if (fs.existsSync(file)) {
                try { fs.rmSync(file, { force: true }); cleaned += 1; } catch { /* 清不掉不影响结果 */ }
            }
        }
    }
    return {
        ok: true, passes, pdf: pdfName, pdfPath, ms: Date.now() - started, cleaned,
        logTail: tail(last.stdout, 4), error: null
    };
}

module.exports = { compileProject, BYPRODUCTS, tail };
