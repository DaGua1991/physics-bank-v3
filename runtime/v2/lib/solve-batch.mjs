/**
 * 批量求解（AI批量求解）：按试卷或已选题目检查缺解析题目，逐题走
 *   build_prompt.py → external/chat → validate.py → apply.py（preserve：有答案只补解析）→ items/update
 * 同一套任务协议走统一 /physics-bank-v2/jobs（type: solve-batch），前端用 PBJobTracker 轮询进度。
 * 并发：批内默认 3 题同时求解（1–5 可调）；模型/校验并发，写回与索引重建串行（批内互斥锁）。
 *
 * 判定：
 *   有答案   = \djykh / \djytk / \djyda 参数非空且不是占位「答案/解析/略」，或 meta.answer 非空
 *   有解析   = \begin{djyjiexi}…\end{djyjiexi} 内容非空，或 meta.analysis 非空
 *   缺解析   = 无解析（含「有答案无解析」；有解析无答案的异常题只列出不处理）
 * 写回（默认 answerPolicy=preserve）：
 *   无答案无解析 → 全量写回（选择写 \djykh，其余写 \djyda + djyjiexi，meta answer/analysis/answerSource=ai）
 *   有答案无解析 → 仅补解析（--analysis-only，不动原答案与 answerSource；AI 答案不同只标 answerMismatch）
 */
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { readExternalStore } from './model-gateway.mjs';
import { solveSkillReady, solveItemOnce, applySolveResult } from './solve-core.mjs';
import { findBraceArg, findEnv } from './qtex-answers.mjs';
import { writeJsonAtomic, readJsonFile, listJobIds, isUnfinishedJob, normalizeJobStatus, newJobId, JOB_ACTIVE } from './job-protocol.mjs';
import { createJobQueue } from './job-queue.mjs';
import { activeBankRoot, localOrigin } from './bank-root.mjs';
import { readJsonBody, httpError, errorStatus } from './http-body.mjs';

const PREFIX = '/physics-bank-v2/solve-batch';
const MAX_BATCH = 100;
const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 5;
const PLACEHOLDER = /^(?:答案|解析|略)$/;
const runtime = new Map(); // id -> { abort, cancelRequested }

function pickConcurrency(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_CONCURRENCY;
    return Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(n)));
}

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function rootDir(root = activeBankRoot()) { return path.join(root, '工具箱', 'solve-batch'); }
function taskDir(id, root = activeBankRoot()) { return path.join(rootDir(root), id); }
function nowIso() { return new Date().toISOString(); }
function safeId(id) {
    const value = String(id ?? '');
    return value !== '' && value === path.basename(value) && value !== '.' && value !== '..' ? value : null;
}
function cleanArg(value) {
    if (value === null || value === undefined) return '';
    const text = String(value).trim().replace(/^["']|["']$/g, '').trim();
    return PLACEHOLDER.test(text) ? '' : text;
}

/** 读取 meta.yml 顶层标量字段（简化 YAML：单/双引号与转义还原）。 */
function readMetaField(text, key) {
    const m = String(text ?? '').match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
    if (!m) return '';
    let value = m[1].trim();
    if (value === 'null' || value === '~') return '';
    let quote = '';
    if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
        quote = value[0];
        value = value.slice(1, -1);
        if (quote === "'") value = value.replace(/''/g, "'").replace(/\\n/g, '\n');
        else value = value.replace(/\\(.)/g, (_, ch) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch));
    }
    return value.trim();
}

/** 读取并分析单题：是否存在答案 / 解析。题目不存在返回 null。 */
export function inspectItem(root, id) {
    const qdir = path.join(root, 'bank', id);
    const qfile = path.join(qdir, 'q.tex');
    if (!fs.existsSync(qfile)) return null;
    let tex = '';
    let meta = '';
    try { tex = fs.readFileSync(qfile, 'utf8'); } catch { return null; }
    try { meta = fs.readFileSync(path.join(qdir, 'meta.yml'), 'utf8'); } catch { meta = ''; }
    const type = readMetaField(meta, 'type');
    const rawAnswers = ['\\djykh', '\\djytk', '\\djyda'].map((cmd) => cleanArg(findBraceArg(tex, cmd))).filter(Boolean);
    const metaAnswer = readMetaField(meta, 'answer');
    const answer = rawAnswers[0] ?? metaAnswer;
    const hasAnswer = rawAnswers.length > 0 || metaAnswer !== '';
    const jiexi = String(findEnv(tex, 'djyjiexi') ?? '').trim();
    const metaAnalysis = readMetaField(meta, 'analysis');
    const hasAnalysis = jiexi !== '' || metaAnalysis !== '';
    return { id, type, hasAnswer, hasAnalysis, answer };
}

/** 当前可用的默认为外模型（首个启用的 provider）。 */
export function defaultProvider() {
    const providers = readExternalStore().providers.filter((p) => p && p.enabled !== false && p.id);
    const pick = providers[0];
    if (!pick) return null;
    return { id: String(pick.id), name: String(pick.name || pick.id), model: String(pick.model || '') };
}

function readPaperNode(root, paperId) {
    const file = path.join(root, '工具箱', '试卷', 'papers.json');
    const data = readJsonFile(file);
    const nodes = Array.isArray(data?.paperTree?.nodes) ? data.paperTree.nodes : [];
    const node = nodes.find((n) => n && n.type === 'paper' && String(n.id) === String(paperId));
    return node ?? null;
}

/** 预检：只读，不调模型、不写库。 */
export function buildPlan(root, { paperId = '', itemIds = [] } = {}) {
    let scope = 'items';
    let name = '';
    let rawIds = [];
    const paperKey = String(paperId ?? '').trim();
    if (paperKey !== '') {
        const node = readPaperNode(root, paperKey);
        if (!node) throw httpError(404, 'paper-not-found', '试卷不存在');
        rawIds = Array.isArray(node.ids) ? node.ids : [];
        name = String(node.name ?? '');
        scope = 'paper';
    } else if (Array.isArray(itemIds)) {
        rawIds = itemIds;
        scope = 'bank';
    } else {
        throw httpError(400, 'bad-target', '缺少 paperId 或 itemIds');
    }
    const ids = [...new Set(rawIds.map((v) => String(v ?? '').trim()).filter(Boolean))];
    if (ids.length === 0) throw httpError(400, 'empty-target', '没有可求解的题目');
    const overflow = ids.length > MAX_BATCH;
    if (overflow) throw httpError(400, 'too-many', `单批最多 ${MAX_BATCH} 题（当前 ${ids.length} 题）`);

    const targets = [];
    const skipped = [];
    let noAnswer = 0;
    let answerNoAnalysis = 0;
    ids.forEach((id, index) => {
        const info = inspectItem(root, id);
        if (!info) { skipped.push({ id, reason: 'notFound' }); return; }
        if (info.hasAnalysis) { skipped.push({ id, reason: info.hasAnswer ? 'hasAnalysis' : 'analysisNoAnswer' }); return; }
        if (info.hasAnswer) {
            answerNoAnalysis += 1;
            targets.push({ id, seq: targets.length + 1, type: info.type, reason: 'answerNoAnalysis', action: 'analysis' });
        } else {
            noAnswer += 1;
            targets.push({ id, seq: targets.length + 1, type: info.type, reason: 'noAnswer', action: 'full' });
        }
    });
    const provider = defaultProvider();
    return {
        ok: true,
        scope,
        paperId: scope === 'paper' ? paperKey : '',
        name,
        total: ids.length,
        missing: targets.length,
        nothingToDo: targets.length === 0,
        breakdown: { noAnswer, answerNoAnalysis },
        targets,
        skipped,
        skippedCount: skipped.length,
        answerPolicy: 'preserve',
        provider
    };
}

function normalizeAnswerForCompare(value) {
    return String(value ?? '')
        .replace(/\\left|\\right|\\mathrm|\\text|\\rm|\\,|\\;|\\!|\\quad|\\qquad/g, '')
        .replace(/[\s$~{}\\^_]/g, '')
        .replace(/[（）()]/g, '')
        .toLowerCase();
}
function answerMismatch(existing, incoming, type) {
    const a = String(existing ?? '').trim();
    const b = String(incoming ?? '').trim();
    if (b === '') return false;
    if (String(type ?? '').includes('选择')) {
        const letters = (s) => [...new Set(s.toUpperCase().replace(/[^A-Z]/g, '').split(''))].sort().join('');
        const la = letters(a);
        const lb = letters(b);
        return la !== '' && lb !== '' && la !== lb;
    }
    const na = normalizeAnswerForCompare(a);
    const nb = normalizeAnswerForCompare(b);
    return na !== '' && nb !== '' && na !== nb;
}

export function registerSolveBatch(ctx, options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => console.log(`[solve-batch] ${message}`);
    /** 题库根解析（默认每次现算 activeBankRoot；单测可注入沙箱目录）。 */
    const rootOf = typeof options.bankRoot === 'function' ? options.bankRoot : (typeof options.bankRoot === 'string' ? () => options.bankRoot : activeBankRoot);
    const solver = typeof options.solver === 'function' ? options.solver : solveItemOnce;
    const applier = typeof options.applier === 'function' ? options.applier : applySolveResult;
    try { fs.mkdirSync(rootDir(rootOf()), { recursive: true }); } catch { /* ignore */ }

    function save(task) {
        task.updatedAt = nowIso();
        writeJsonAtomic(path.join(taskDir(task.id, rootOf()), 'task.json'), task);
    }
    function get(id) {
        const clean = safeId(id);
        if (clean === null) return null;
        const task = readJsonFile(path.join(taskDir(clean, rootOf()), 'task.json'));
        return task && typeof task === 'object' ? task : null;
    }
    function list() {
        return listJobIds(rootDir(rootOf()))
            .map((id) => get(id))
            .filter(Boolean)
            .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    }
    function activeTasks() {
        return list().filter((task) => JOB_ACTIVE.has(normalizeJobStatus(task.status)));
    }

    function recomputeProgress(task) {
        const items = Array.isArray(task.result?.items) ? task.result.items : [];
        const total = items.length || 1;
        const finished = items.filter((it) => ['done', 'failed', 'skipped', 'cancelled'].includes(it.status)).length;
        const percent = Math.max(0, Math.min(100, Math.round((finished / total) * 100)));
        task.progress = { percent, stage: task.stage || '' };
        task.stage = task.stage || task.progress.stage;
    }
    function syncCounts(task) {
        const items = Array.isArray(task.result?.items) ? task.result.items : [];
        task.result.total = items.length;
        task.result.applied = items.filter((it) => it.status === 'done').length;
        task.result.failed = items.filter((it) => it.status === 'failed').length;
        task.result.skipped = items.filter((it) => it.status === 'skipped').length;
        task.result.cancelled = items.filter((it) => it.status === 'cancelled').length;
        task.result.succeeded = task.result.applied;
        recomputeProgress(task);
    }

    function markCancelled(task, rt = null) {
        if (rt) rt.cancelRequested = true;
        task.cancelRequested = true;
        const items = Array.isArray(task.result?.items) ? task.result.items : [];
        for (const item of items) {
            if (item.status === 'pending') { item.status = 'cancelled'; item.stage = '已取消'; }
            else if (item.status === 'running') { item.status = 'cancelled'; item.stage = '已取消'; item.error = null; }
        }
        task.status = 'cancelled'; task.stage = '已取消'; task.error = null;
        task.finishedAt = nowIso();
        syncCounts(task);
        save(task);
    }

    /** 批内写回互斥：apply.py 写题 + items/update 全量重建索引同一时刻只跑一题。 */
    let applyChain = Promise.resolve();
    function withApplyLock(fn) {
        const run = applyChain.then(fn);
        applyChain = run.catch(() => {});
        return run;
    }

    /** 进度阶段：并发时按「已结束题数 / 总题数 + 正在求解数」展示。 */
    function refreshBatchStage(task) {
        const items = Array.isArray(task.result?.items) ? task.result.items : [];
        const total = items.length;
        const finished = items.filter((it) => ['done', 'failed', 'skipped', 'cancelled'].includes(it.status)).length;
        const running = items.filter((it) => it.status === 'running').length;
        task.stage = running > 0 ? `已完成 ${finished}/${total} · ${running} 题求解中` : `已完成 ${finished}/${total}`;
        syncCounts(task);
        task.progress.stage = task.stage;
    }

    async function runBatch(task) {
        const rt = runtime.get(task.id) || { abort: new AbortController(), cancelRequested: false };
        runtime.set(task.id, rt);
        if (task.cancelRequested) { markCancelled(task, rt); return; }
        task.status = 'running';
        task.startedAt = task.startedAt || nowIso();
        task.stage = '准备题目';
        task.finishedAt = null;
        syncCounts(task);
        save(task);

        const items = task.result.items;
        const isCancelled = () => rt.cancelRequested || task.cancelRequested;
        const concurrency = pickConcurrency(task.concurrency);
        let cursor = 0;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        async function runItem(item) {
            if (isCancelled() || item.status !== 'pending') return;
            const root = rootOf();
            const qdir = path.join(root, 'bank', item.id);
            const info = inspectItem(root, item.id);
            if (!info) {
                item.status = 'failed'; item.stage = '失败'; item.error = '题目不存在'; item.durationMs = 0;
                refreshBatchStage(task); save(task);
                return;
            }
            if (info.hasAnalysis) {
                item.status = 'skipped'; item.stage = '跳过'; item.error = null; item.durationMs = 0;
                item.action = info.hasAnswer ? 'analysis' : 'full';
                refreshBatchStage(task); save(task);
                return;
            }
            const action = info.hasAnswer ? 'analysis' : 'full';
            item.action = action;
            item.status = 'running';
            item.stage = '模型求解';
            item.startedAt = nowIso();
            item.durationMs = 0;
            item.error = null;
            item.answerMismatch = false;
            refreshBatchStage(task);
            save(task);

            const startedAt = Date.now();
            let done = false;
            let lastError = null;
            let backoff = 1200;
            for (let attempt = 1; attempt <= 2 && !done; attempt += 1) {
                if (isCancelled()) break;
                try {
                    if (attempt === 2) {
                        item.stage = '重试求解';
                        save(task);
                        await sleep(backoff);
                        if (isCancelled()) break;
                    }
                    const workDir = path.join(taskDir(task.id, rootOf()), 'items', item.id, attempt === 1 ? 'run1' : 'run2');
                    const solved = await solver({
                        itemId: item.id,
                        qdir,
                        workDir,
                        providerId: task.providerId,
                        signal: rt.abort.signal,
                        onStage: (stageName) => {
                            if (isCancelled()) return;
                            const label = stageName === '校验结果' ? '校验结果' : stageName;
                            item.stage = label;
                            save(task);
                        }
                    });
                    item.stage = '写入题库';
                    save(task);
                    // 写回阶段（apply.py + items/update 重建索引）批内串行；排队期间被取消则不再写回
                    const writeResult = await withApplyLock(async () => {
                        if (isCancelled()) return { skipped: true };
                        await applier({
                            itemId: item.id,
                            qdir,
                            rawResult: solved.result,
                            origin: task.origin,
                            analysisOnly: action === 'analysis'
                        });
                        return { skipped: false };
                    });
                    if (writeResult.skipped) break;
                    // 写回已完成的题即使遇到取消也保留为 done（取消语义：正在写回的题写完保留）
                    if (action === 'analysis') item.answerMismatch = answerMismatch(info.answer, solved.result.answer, info.type);
                    item.model = solved.model || '';
                    item.status = 'done';
                    item.stage = '已应用';
                    item.error = null;
                    item.durationMs = Date.now() - startedAt;
                    done = true;
                } catch (error) {
                    if (isCancelled()) break;
                    lastError = error;
                    if (/HTTP (?:429|503)\b/.test(String(error?.message ?? ''))) backoff = 3000;
                }
            }
            if (!done) {
                if (isCancelled()) {
                    if (item.status === 'running' || item.status === 'pending') {
                        item.status = 'cancelled'; item.stage = '已取消'; item.error = null;
                    }
                } else {
                    item.status = 'failed';
                    item.stage = '失败';
                    item.error = String(lastError?.message ?? lastError ?? '求解失败').slice(0, 600);
                    item.durationMs = Date.now() - startedAt;
                }
            }
            syncCounts(task);
            if (!isCancelled()) refreshBatchStage(task);
            save(task);
        }

        const workerCount = Math.min(concurrency, Math.max(1, items.length));
        const workers = [];
        for (let w = 0; w < workerCount; w += 1) {
            workers.push((async () => {
                while (!isCancelled()) {
                    const index = cursor;
                    cursor += 1;
                    if (index >= items.length) break;
                    try {
                        await runItem(items[index]);
                    } catch (error) {
                        const item = items[index];
                        if (item && !isCancelled()) {
                            item.status = 'failed'; item.stage = '失败';
                            item.error = String(error?.message ?? error).slice(0, 600);
                            syncCounts(task); refreshBatchStage(task); save(task);
                        }
                    }
                }
            })());
        }
        await Promise.all(workers);

        if (isCancelled()) {
            markCancelled(task, rt);
            runtime.delete(task.id);
            return;
        }
        syncCounts(task);
        const failed = task.result.failed;
        const totalCount = task.result.total;
        if (failed === 0) {
            task.status = 'done'; task.stage = '已完成'; task.error = null;
        } else if (failed >= totalCount) {
            task.status = 'failed'; task.stage = '失败'; task.error = `${failed} 题求解失败`;
        } else {
            task.status = 'partial'; task.stage = '部分完成'; task.error = null;
        }
        task.finishedAt = nowIso();
        task.progress = { percent: 100, stage: task.stage };
        save(task);
        runtime.delete(task.id);
    }

    const queue = createJobQueue({
        concurrency: 1,
        run: async (task) => {
            const rt = runtime.get(task.id) || { abort: new AbortController(), cancelRequested: false };
            runtime.set(task.id, rt);
            let resolveDone = null;
            rt.done = new Promise((resolve) => { resolveDone = resolve; });
            try { await runBatch(task); }
            catch (error) {
                const fresh = get(task.id);
                if (fresh) {
                    if (fresh.cancelRequested) markCancelled(fresh, rt);
                    else {
                        fresh.status = 'failed'; fresh.stage = '失败';
                        fresh.error = String(error?.message ?? error).slice(0, 600);
                        fresh.finishedAt = nowIso();
                        save(fresh);
                    }
                }
                runtime.delete(task.id);
            } finally {
                try { resolveDone?.(); } catch { /* ignore */ }
                rt.done = null;
            }
        }
    });

    function createTask(payload, origin = 'http://127.0.0.1') {
        if (!solveSkillReady()) throw httpError(400, 'skill-missing', '求解技能文件缺失');
        const plan = buildPlan(rootOf(), {
            paperId: payload?.paperId ?? '',
            itemIds: Array.isArray(payload?.itemIds) ? payload.itemIds : undefined
        });
        if (plan.nothingToDo) throw httpError(400, 'nothing-to-do', '没有缺解析的题目');
        const providerId = String(payload?.providerId ?? '').trim() || plan.provider?.id || '';
        if (providerId === '') throw httpError(400, 'no-provider', '请先在设置里添加外部模型');
        const provider = readExternalStore().providers.find((p) => p && p.id === providerId);
        if (!provider || provider.enabled === false) throw httpError(400, 'no-provider', '所选外部模型不可用，请先在设置里配置');
        const concurrency = pickConcurrency(payload?.concurrency);
        // 同一试卷或题目重叠的运行中批次 → 返回 activeJobId 让前端直接接管
        const overlapIds = new Set(plan.targets.map((t) => t.id));
        for (const existing of activeTasks()) {
            const samePaper = plan.paperId !== '' && existing.paperId === plan.paperId;
            const existingIds = (existing.result?.items ?? []).map((it) => it.id);
            const overlap = existingIds.some((id) => overlapIds.has(id));
            if (samePaper || overlap) {
                throw Object.assign(httpError(409, 'batch-active', '该批题目已有求解任务在运行'), { extra: { activeJobId: existing.id } });
            }
        }
        const id = newJobId('sb');
        const createdAt = nowIso();
        const items = plan.targets.map((t) => ({
            id: t.id, seq: t.seq, type: t.type, action: t.action,
            status: 'pending', stage: '等待中', error: null, answerMismatch: false, durationMs: 0
        }));
        const title = plan.name ? `AI批量求解 · ${plan.name}` : `AI批量求解 · 已选 ${items.length} 题`;
        const task = {
            id, type: 'solve-batch', kind: 'solve-batch',
            scope: plan.scope, paperId: plan.paperId, name: plan.name,
            title, providerId, providerName: String(provider.name || provider.id), model: String(provider.model || ''),
            concurrency,
            origin, status: 'queued', stage: '排队中', progress: { percent: 0, stage: '排队中' },
            answerPolicy: plan.answerPolicy,
            createdAt, updatedAt: createdAt, startedAt: null, finishedAt: null, error: null,
            cancelRequested: false,
            result: {
                total: items.length, applied: 0, failed: 0, skipped: 0, cancelled: 0, succeeded: 0,
                items
            }
        };
        save(task);
        queue.enqueue(task);
        return task;
    }

    async function cancelTask(id) {
        const task = get(id);
        if (!task) return null;
        if (!JOB_ACTIVE.has(normalizeJobStatus(task.status))) {
            throw Object.assign(new Error('任务已结束，无法取消'), { code: 'job-not-cancelable', status: 409 });
        }
        const rt = runtime.get(task.id);
        if (rt) {
            rt.cancelRequested = true;
            task.cancelRequested = true;
            if (rt.abort) { try { rt.abort.abort(); } catch { /* ignore */ } }
            // 等当前写回的一题收尾（取消语义：正在写回的题写完并保留），避免先返回 cancelled 又偷偷变 done
            if (rt.done) {
                await Promise.race([
                    rt.done,
                    new Promise((resolve) => setTimeout(resolve, 5000))
                ]);
            }
            const fresh = get(task.id);
            if (fresh) {
                if (JOB_ACTIVE.has(normalizeJobStatus(fresh.status))) markCancelled(fresh, rt);
                return fresh;
            }
        }
        queue.remove(task.id);
        markCancelled(task, rt);
        return task;
    }
    function removeTask(id) {
        const task = get(id);
        if (!task) return null;
        if (isUnfinishedJob(normalizeJobStatus(task.status))) {
            throw Object.assign(new Error('任务进行中，无法删除'), { code: 'job-active', status: 409 });
        }
        runtime.delete(task.id);
        try { fs.rmSync(taskDir(task.id, rootOf()), { recursive: true, force: true }); } catch { /* ignore */ }
        return task;
    }

    // 启动恢复：上次进程遗留的 queued/running 标失败，已写入的题不回滚。
    try {
        for (const task of list()) {
            if (!JOB_ACTIVE.has(normalizeJobStatus(task.status))) continue;
            const items = Array.isArray(task.result?.items) ? task.result.items : [];
            for (const item of items) {
                if (item.status === 'running') { item.status = 'failed'; item.stage = '失败'; item.error = '应用重启中断，请重新发起'; }
                else if (item.status === 'pending') { item.status = 'cancelled'; item.stage = '未执行'; }
            }
            task.status = 'failed'; task.stage = '应用重启中断';
            task.error = '应用重启中断，请重新发起'; task.finishedAt = nowIso();
            task.progress = { percent: 100, stage: task.stage };
            save(task);
        }
    } catch { /* ignore */ }

    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        try {
            if (parts.length === 1 && parts[0] === 'plan' && req.method === 'POST') {
                const payload = await readJsonBody(req, { limit: 1024 * 1024 });
                const plan = buildPlan(rootOf(), {
                    paperId: payload?.paperId ?? '',
                    itemIds: Array.isArray(payload?.itemIds) ? payload.itemIds : undefined
                });
                json(res, 200, plan);
                return;
            }
            json(res, 404, { ok: false, error: '路由不存在' });
        } catch (error) {
            json(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'bad-request', error: String(error?.message ?? error) });
        }
    }

    const adapter = {
        type: 'solve-batch',
        get root() { return rootDir(rootOf()); },
        create: (payload, origin) => createTask(payload, origin),
        list: () => list(),
        get: (id) => get(id),
        cancel: (id) => cancelTask(id),
        remove: (id) => removeTask(id),
        capabilities: (job) => {
            const status = normalizeJobStatus(job?.status);
            return {
                cancel: isUnfinishedJob(status), delete: !isUnfinishedJob(status),
                pin: false, reveal: true, archive: true, artifacts: true,
                retry: false, applySolve: false, download: false
            };
        }
    };

    if (options.exposeRoutes !== false) {
        ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }, 'physics-bank-v2: 批量求解'), 'physics-bank-v2: 批量求解');
    }
    log(`solve-batch ready ${rootDir()}`);
    return { PREFIX, adapter };
}
