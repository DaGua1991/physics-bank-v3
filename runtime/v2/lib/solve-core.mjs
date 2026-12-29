/**
 * 单题求解公共链路（题目精修「AI 求解」与批量求解共用）。
 *
 *   build_prompt.py → external/chat → validate.py --fix → result.json
 *   apply.py（可选 --analysis-only）→ POST /physics-bank/items/update（失败回滚备份）
 *
 * 不读写任务状态；任务编排（排队、取消、进度）由调用方负责。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import platform from '../../platform.cjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chat as modelChat } from './model-gateway.mjs';
import { localOrigin, internalHeaders } from './bank-root.mjs';
import { applySolutionToDir } from './qtex-apply.mjs';
import { repairQtexText } from '../../v1/lib/host/qtex-spec.cjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');

function pythonBin() { return platform.pythonBin(); }
function script(name) { return path.join(SKILL_ROOT, 'scripts', name); }
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2));
    fs.renameSync(temp, file);
}

export function solveSkillReady() {
    return fs.existsSync(path.join(SKILL_ROOT, 'prompts', 'solve.md')) && fs.existsSync(script('build_prompt.py'));
}

function run(command, args, timeout = 300000, cwd = undefined, signal = undefined) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = ''; let err = ''; let settled = false; let timer = null;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (signal) signal.removeEventListener?.('abort', onAbort);
            if (error) reject(error); else resolve(value);
        };
        const onAbort = () => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('任务已取消')); };
        if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener?.('abort', onAbort, { once: true });
        }
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { err += chunk; });
        timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('执行超时')); }, timeout);
        child.on('error', (error) => finish(error));
        child.on('close', (code) => {
            if (code === 0) finish(null, { out, err });
            else finish(new Error((err || out || `退出 ${code}`).slice(-1800)));
        });
    });
}

/**
 * 对单题执行求解并校验，产物写到 workDir（prompt.txt / prompt.json / model-raw.txt / validate.log / result.json）。
 * 返回 { result, model, usage, warn }。取消时抛「任务已取消」。
 */
export async function solveItemOnce({ itemId, qdir, workDir, providerId, signal, onStage }) {
    const dir = String(qdir ?? '');
    if (!fs.existsSync(path.join(dir, 'q.tex'))) throw new Error(`题目不存在：${itemId}`);
    if (!solveSkillReady()) throw new Error('gua-qbank-solve 技能文件缺失');
    fs.mkdirSync(workDir, { recursive: true });

    onStage?.('组装提示词');
    const promptRun = await run(pythonBin(), [script('build_prompt.py'), dir, '--json', '--with-images'], 120000, workDir, signal);
    let prompt;
    try { prompt = JSON.parse(promptRun.out); } catch { throw new Error('build_prompt.py 没有返回有效 JSON'); }
    fs.writeFileSync(path.join(workDir, 'prompt.txt'), String(prompt.user ?? ''), 'utf8');
    writeJson(path.join(workDir, 'prompt.json'), {
        id: prompt.id, type: prompt.type, user: prompt.user,
        images: prompt.images ?? [], image_count: (prompt.image_data ?? []).length
    });

    const content = [{ type: 'text', text: String(prompt.user ?? '') }];
    for (const image of Array.isArray(prompt.image_data) ? prompt.image_data : []) {
        if (!image || typeof image.b64 !== 'string') continue;
        content.push({ type: 'image_url', image_url: { url: `data:${image.mime || 'image/png'};base64,${image.b64}` } });
    }
    const messages = [];
    if (typeof prompt.system === 'string' && prompt.system.trim() !== '') messages.push({ role: 'system', content: prompt.system });
    messages.push({ role: 'user', content });

    onStage?.('模型求解');
    const answer = await modelChat({ providerId, messages, temperature: 0.1, timeoutMs: 900000, signal });
    if (answer.ok !== true) throw new Error(answer.message || '外部模型调用失败');
    fs.writeFileSync(path.join(workDir, 'model-raw.txt'), String(answer.text ?? ''), 'utf8');

    onStage?.('校验结果');
    const rawFile = path.join(workDir, 'model-raw.txt');
    const resultFile = path.join(workDir, 'result.json');
    let checked;
    try {
        checked = await run(pythonBin(), [script('validate.py'), rawFile, '--fix', '-o', resultFile, '--qtex', path.join(dir, 'q.tex')], 120000, workDir, signal);
    } catch (error) {
        throw new Error(`validate.py 未通过：${String(error?.message ?? error)}`);
    }
    fs.writeFileSync(path.join(workDir, 'validate.log'), `${checked.out}\n${checked.err}`, 'utf8');
    const result = readJson(resultFile);
    if (!result || typeof result !== 'object') throw new Error('validate.py 没有生成结果 JSON');
    return { result, model: answer.model ?? '', usage: answer.usage ?? null, warn: String(result.warn ?? '') };
}

/**
 * 把校验过的求解结果写回题目目录并刷新索引。
 * analysisOnly=true 时只写 djyjiexi / meta.analysis，保留原答案与 answerSource。
 * 索引刷新失败会用 apply.py 的备份回滚 q.tex / meta.yml 后抛错。
 */
export async function applySolveResult({ itemId, qdir, rawResult, request = null, origin: originArg = '', analysisOnly = false }) {
    const dir = String(qdir ?? '');
    if (!fs.existsSync(path.join(dir, 'q.tex'))) throw new Error(`题目不存在：${itemId}`);
    const requestLike = request && typeof request === 'object' ? request : null;
    const origin = originArg || (requestLike ? localOrigin(requestLike) : (typeof request === 'string' && request !== '' ? request : 'http://127.0.0.1'));
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-apply-'));
    const input = path.join(tempDir, 'input.json');
    const validated = path.join(tempDir, 'validated.json');
    try {
        fs.writeFileSync(input, JSON.stringify(rawResult ?? {}), 'utf8');
        await run(pythonBin(), [script('validate.py'), input, '--fix', '-o', validated, '--qtex', path.join(dir, 'q.tex')], 120000, tempDir);
        const result = readJson(validated);
        if (!result) throw new Error('应用前校验没有生成结果');
        const applied = await applySolutionToDir(dir, validated, { cwd: tempDir, timeout: 180000, analysisOnly });
        // 求解写回后规范自检 + 无损自动修复（位于 /items/update 重算指纹之前；异常静默降级，不阻断）
        let spec = { specFixed: 0, specWarnings: [], specNotice: '' };
        try {
            const qfile = path.join(dir, 'q.tex');
            if (fs.existsSync(qfile)) {
                const repaired = repairQtexText(fs.readFileSync(qfile));
                if (repaired.changed) fs.writeFileSync(qfile, repaired.tex, 'utf8');
                spec = { specFixed: repaired.specFixed, specWarnings: repaired.specWarnings, specNotice: repaired.specNotice };
            }
        } catch { /* 规范检查异常不影响求解写回 */ }
        const backup = (String(applied.out ?? '').match(/备份：(.+)/) ?? [])[1]?.trim() ?? '';
        const patch = analysisOnly
            ? { analysis: result.analysis ?? '' }
            : { answer: result.answer ?? '', analysis: result.analysis ?? '', answerSource: 'ai' };
        let update = {};
        try {
            const response = await fetch(`${origin}/physics-bank/items/update`, {
                method: 'POST',
                headers: requestLike ? internalHeaders(requestLike, { 'content-type': 'application/json' }) : { 'content-type': 'application/json' },
                body: JSON.stringify({ ids: [itemId], patch }),
                signal: AbortSignal.timeout(30000)
            });
            update = await response.json().catch(() => ({}));
            if (!response.ok || update.ok !== true) throw new Error(`索引刷新失败：${update.message || update.error || response.status}`);
        } catch (error) {
            if (backup && fs.existsSync(backup)) {
                try {
                    for (const name of ['q.tex', 'meta.yml']) {
                        const saved = path.join(backup, name);
                        if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(dir, name));
                    }
                } catch { /* 回滚尽力而为，原错误仍抛出 */ }
            }
            throw error;
        }
        return { result, backup, update, ...spec };
    } finally {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}
