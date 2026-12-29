/**
 * 求解结果写回 q.tex / meta.yml 的统一入口：复用 gua-qbank-solve/scripts/apply.py。
 *
 * 编辑页「模型求解 → 应用并保存」（workbench.mjs）、快速求解草稿（solve-draft.mjs）与
 * 智能入库识别后的 AI 解答回填（intake-recognize.mjs）共用同一份写回规则，不在 JS 侧另写实现。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const platform = require('../../platform.cjs');
const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');

export function applyScriptPath() { return path.join(SKILL_ROOT, 'scripts', 'apply.py'); }
export function applyPythonBin() { return platform.pythonBin(); }

/**
 * 对已有题目目录运行 apply.py（就地更新 q.tex 与 meta.yml，自动备份）。
 * 返回 { out, err }；out 含「备份：…」行供调用方解析。
 */
export async function applySolutionToDir(qdir, resultFile, { cwd = undefined, timeout = 180000, backup = true, analysisOnly = false } = {}) {
    const args = [applyScriptPath(), String(qdir), String(resultFile)];
    if (analysisOnly === true) args.push('--analysis-only');
    if (backup === false) args.push('--no-backup');
    const out = await execFileAsync(applyPythonBin(), args, {
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        ...(cwd ? { cwd } : {})
    });
    return { out: String(out.stdout ?? ''), err: String(out.stderr ?? '') };
}

/**
 * 对单段 q.tex 文本应用一份求解结果（answer / analysis / tex_answer / tex_jiexi），
 * 返回写回后的 q.tex 文本（临时目录不落用户题库）。
 */
export async function applySolutionToQtex(tex, result, { timeout = 180000 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtex-apply-'));
    try {
        fs.writeFileSync(path.join(dir, 'q.tex'), String(tex ?? ''), 'utf8');
        // apply.py 会同步写 meta.yml；这里只关心 q.tex，给一个最小占位 meta 即可。
        fs.writeFileSync(path.join(dir, 'meta.yml'), 'id: temp\n', 'utf8');
        const resultFile = path.join(dir, 'result.json');
        fs.writeFileSync(resultFile, JSON.stringify(result ?? {}), 'utf8');
        await applySolutionToDir(dir, resultFile, { timeout, backup: false });
        return { tex: fs.readFileSync(path.join(dir, 'q.tex'), 'utf8') };
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}
