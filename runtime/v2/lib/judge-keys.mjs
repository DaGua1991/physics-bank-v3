/**
 * 答案基准：AI 解析 → 人工逐行复核 → 冻结 → 回填题库。
 *
 * 复核编辑器（vendor/gua-scoring-key）按**批次**开：只把本批次的题号用软链
 * 拼进一个临时目录，编辑器里不会出现别的批次的题。
 */
import fs from 'node:fs';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { solve as modelSolve } from './solve-draft.mjs';
import { readExternalStore } from './model-gateway.mjs';
import { readJsonBody, errorStatus } from './http-body.mjs';
import { writeJsonAtomic, normalizeJobStatus, isUnfinishedJob, normalizeCapabilities } from './job-protocol.mjs';
import { localOrigin, internalHeaders } from './bank-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-judge');
const SOLVE = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');
const KEY = path.resolve(HERE, '..', 'vendor', 'gua-scoring-key');
const PREFIX = '/physics-bank-v2/judge/keys';

const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const keysRoot = () => path.join(bankRoot(), '工具箱', 'judge', 'keys');
const editorRoot = () => path.join(bankRoot(), '工具箱', 'judge', 'editor');
const py = () => platform.pythonBin();
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const safeId = (id) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(id ?? '')) && !String(id).includes('..');

/** q.tex 里 \includegraphics 的顺序就是题卡里「图 N」的顺序，宽度/对齐也以它为准。 */
export function figuresFromTex(tex) {
  const text = String(tex ?? '').replace(/^[ \t]*%.*$/gm, '');
  const refs = [];
  const re = /\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const file = match[2].trim().replace(/^["']|["']$/g, '');
    if (file === '') continue;
    const width = /width\s*=\s*([\d.]+)\s*cm/.exec(match[1] ?? '');
    const before = text.slice(0, match.index);
    let align = 'center';
    let last = -1;
    for (const env of ['center', 'flushright', 'flushleft']) {
      const begin = before.lastIndexOf(`\\begin{${env}}`);
      const end = before.lastIndexOf(`\\end{${env}}`);
      if (begin > end && begin > last) { last = begin; align = env; }
    }
    refs.push({ file, widthCm: width ? Number(width[1]) : null, align });
  }
  return { figs: refs.map((entry) => entry.file), assets: refs };
}

/** apply.py 要的是 JSON 文件路径，不是 JSON 字符串：优先用可写的这次解析结果。 */
function solutionPathOf(id) {
  return [path.join(keysRoot(), id, 'solution.json'), path.join(VENDOR, 'data', 'solutions', `${id}.json`)].find((file) => fs.existsSync(file)) || null;
}

function solutionOf(id) {
  const file = solutionPathOf(id);
  return file === null ? null : JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 回填的是 AI 的答案与解析，元数据要标成 ai（题库卡片才会显示「AI 生成答案」）。 */
async function markAiAnswer(req, id) {
  try {
    const response = await fetch(`${localOrigin(req)}/physics-bank/items/update`, {
      method: 'POST',
      headers: internalHeaders(req, { 'content-type': 'application/json' }),
      body: JSON.stringify({ ids: [id], patch: { answerSource: 'ai' } }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return false;
    const data = await response.json().catch(() => null);
    return data?.ok === true;
  } catch { return false; }
}

function status(id) {
  const dir = path.join(keysRoot(), id);
  const vend = path.join(VENDOR, 'data', 'keys', id);
  const base = fs.existsSync(dir) ? dir : vend;
  const keyFile = ['answer_key.v1.json', 'answer_key.v2.json', 'answer_key.v3.json'].map((name) => path.join(base, name)).find((file) => fs.existsSync(file));
  const draft = fs.existsSync(path.join(base, 'draft.json'));
  const solution = fs.existsSync(path.join(VENDOR, 'data', 'solutions', `${id}.json`)) || fs.existsSync(path.join(dir, 'solution.json'));
  let key = null;
  try { key = JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch { /* 没有冻结基准 */ }
  let tex = '';
  try { tex = fs.readFileSync(path.join(bankRoot(), 'bank', id, 'q.tex'), 'utf8'); } catch { /* 题不在库里 */ }
  const { figs, assets } = figuresFromTex(tex);
  const applied = /\\begin\{djyjiexi\}/.test(tex);
  let solutionAnswer = '';
  let solutionAnalysis = '';
  if (solution && !applied) {
    try {
      const solved = solutionOf(id);
      solutionAnswer = String(solved?.answer || '');
      solutionAnalysis = String(solved?.analysis || '');
    } catch { /* 解析文件损坏时不影响列表 */ }
  }
  return {
    id,
    tex,
    figs,
    assets,
    applied,
    frozen: Boolean(key && key.status === 'frozen'),
    key: key ? { version: key.version, sha256: key.sha256, status: key.status, stats: key.stats } : null,
    draft,
    solution,
    solutionAnswer,
    solutionAnalysis,
    dir: base
  };
}

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(py(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(out) : reject(new Error(out.slice(-1500) || `退出 ${code}`)));
  });
}

function ensureKeyDir(id) {
  const dir = path.join(keysRoot(), id);
  if (!fs.existsSync(dir)) {
    const vend = path.join(VENDOR, 'data', 'keys', id);
    if (fs.existsSync(vend)) fs.cpSync(vend, dir, { recursive: true });
    else fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** 由 solution.json 拆草稿；split.py 从 solution.id 取题号，模型没给就补成真实题号。 */
async function buildDraft(id) {
  const dir = ensureKeyDir(id);
  const solution = path.join(dir, 'solution.json');
  const qtex = path.join(bankRoot(), 'bank', id, 'q.tex');
  if (!fs.existsSync(solution) || !fs.existsSync(qtex)) return false;
  await run([path.join(KEY, 'scripts', 'split.py'), solution, '--qtex', qtex, '-o', path.join(dir, 'draft.json')]);
  return fixDraftId(id);
}

function fixDraftId(id) {
  const file = path.join(keysRoot(), id, 'draft.json');
  if (!fs.existsSync(file)) return false;
  const draft = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (draft.bank_id !== id) {
    draft.bank_id = id;
    fs.writeFileSync(file, JSON.stringify(draft, null, 2));
  }
  return true;
}

/** 有 solution 但没 draft 时补跑 split.py；返回 draft 是否可用。 */
async function ensureDraft(id) {
  const dir = ensureKeyDir(id);
  if (fs.existsSync(path.join(dir, 'draft.json'))) return fixDraftId(id);
  const solution = path.join(dir, 'solution.json');
  const qtex = path.join(bankRoot(), 'bank', id, 'q.tex');
  if (!fs.existsSync(solution) || !fs.existsSync(qtex)) return false;
  try {
    await buildDraft(id);
  } catch { return false; }
  return fs.existsSync(path.join(dir, 'draft.json'));
}

/* ------------------------------- AI 解析任务 ------------------------------ */

/* 一次解析要几分钟，不能放在一个 HTTP 请求里等：宿主 5 分钟请求超时就断了。
   所以走「建任务 → 轮询进度」，和 solve-draft 用同一套交互。
   任务持久化到 工具箱/judge/keys/tasks/<id>.json：重启后能列出历史任务，
   原进程未完成的标为失败，不再出现「只有内存 Map、刷新即失踪」。 */
const solveTasks = new Map();
const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tasksRoot = (root = bankRoot()) => path.join(root, '工具箱', 'judge', 'keys', 'tasks');
const taskFile = (id, root = bankRoot()) => path.join(tasksRoot(root), `${id}.json`);

function readFigures(dir) {
  const figDir = path.join(dir, 'fig');
  if (!fs.existsSync(figDir)) return [];
  return fs.readdirSync(figDir)
    .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
    .slice(0, 12)
    .map((name) => ({ data: fs.readFileSync(path.join(figDir, name)).toString('base64') }));
}

function metaType(dir) {
  try {
    const meta = fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8');
    const match = /^\s*type\s*:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(meta);
    return match ? match[1].trim() : '计算题';
  } catch { return '计算题'; }
}

function taskView(task) {
  return { id: task.id, bankId: task.bankId, status: task.status, stage: task.stage, progress: task.progress, stats: task.stats, error: task.error, startedAt: task.startedAt };
}

function normalizeTask(task) {
  return {
    id: String(task?.id ?? ''),
    bankId: String(task?.bankId ?? ''),
    bankRoot: String(task?.bankRoot ?? ''),
    status: normalizeJobStatus(task?.status),
    stage: String(task?.stage ?? ''),
    progress: Number.isFinite(Number(task?.progress)) ? Math.max(0, Math.min(100, Number(task.progress))) : 0,
    stats: task?.stats ?? null,
    error: task?.error ?? null,
    startedAt: Number(task?.startedAt) || null,
    finishedAt: Number(task?.finishedAt) || null,
    updatedAt: Number(task?.updatedAt) || Number(task?.finishedAt) || Number(task?.startedAt) || null
  };
}

function taskRecord(task) {
  const iso = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? new Date(Number(value)).toISOString() : null);
  return {
    ...taskView(task),
    type: 'judge-keys',
    title: `整卷解析 · ${task.bankId}`,
    createdAt: iso(task.startedAt),
    updatedAt: iso(task.updatedAt ?? task.finishedAt ?? task.startedAt),
    finishedAt: iso(task.finishedAt)
  };
}

function saveTask(task) {
  if (!TASK_ID_RE.test(String(task?.id ?? ''))) return;
  try { writeJsonAtomic(taskFile(task.id, task.bankRoot || bankRoot()), normalizeTask(task)); } catch { /* 持久化失败不阻断后台任务 */ }
}

function readStoredTask(id) {
  if (!TASK_ID_RE.test(String(id ?? ''))) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(taskFile(id), 'utf8'));
    if (!raw || typeof raw !== 'object' || raw.id !== id || !raw.bankId) return null;
    return normalizeTask(raw);
  } catch { return null; }
}

/** 启动/首次访问时把无活跃进程的 queued/running 任务标为失败，避免永远转圈。 */
function recoverTasks() {
  const root = bankRoot();
  let entries = [];
  try { entries = fs.readdirSync(tasksRoot(root)); } catch { return; }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!TASK_ID_RE.test(id)) continue;
    const live = solveTasks.get(id);
    if (live && live.bankRoot === root && (live.status === 'queued' || live.status === 'running')) continue;
    let task;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(tasksRoot(root), name), 'utf8'));
      if (!raw || typeof raw !== 'object' || raw.id !== id) continue;
      task = normalizeTask(raw);
    } catch { continue; }
    if (task.bankRoot !== '' && path.resolve(task.bankRoot) !== root) continue;
    if (task.status !== 'queued' && task.status !== 'running') continue;
    task.bankRoot = root;
    task.status = 'failed';
    task.stage = '失败';
    task.error = task.error || '应用重启中断，请重试';
    task.finishedAt = Date.now();
    task.updatedAt = task.finishedAt;
    saveTask(task);
  }
}

function listSolveTasks() {
  recoverTasks();
  const root = bankRoot();
  const merged = new Map();
  let entries = [];
  try { entries = fs.readdirSync(tasksRoot(root)); } catch { /* 尚无任务目录 */ }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    const task = readStoredTask(id);
    if (!task) continue;
    if (task.bankRoot !== '' && path.resolve(task.bankRoot) !== root) continue;
    const live = solveTasks.get(id);
    merged.set(id, live && live.bankRoot === root ? normalizeTask(live) : task);
  }
  for (const live of solveTasks.values()) {
    if (live.bankRoot !== root || merged.has(live.id)) continue;
    merged.set(live.id, normalizeTask(live));
  }
  return [...merged.values()].sort((left, right) => (right.updatedAt ?? right.startedAt ?? 0) - (left.updatedAt ?? left.startedAt ?? 0));
}

function getSolveTask(id) {
  recoverTasks();
  const root = bankRoot();
  const live = solveTasks.get(id);
  const task = live && live.bankRoot === root ? live : readStoredTask(id);
  if (!task) return null;
  if (task.bankRoot && path.resolve(task.bankRoot) !== root) return null;
  return task;
}

function cancelSolveTask(id) {
  const task = getSolveTask(id);
  if (!task) return null;
  if (task.status !== 'queued' && task.status !== 'running') {
    throw Object.assign(new Error('任务已结束，无法取消'), { code: 'job-not-cancelable' });
  }
  task.status = 'cancelled';
  task.stage = '已取消';
  task.finishedAt = Date.now();
  task.updatedAt = task.finishedAt;
  saveTask(task);
  return task;
}

function removeSolveTask(id) {
  const task = getSolveTask(id);
  if (!task) return null;
  if (task.status === 'queued' || task.status === 'running') {
    throw Object.assign(new Error('任务进行中，无法删除'), { code: 'job-active' });
  }
  solveTasks.delete(id);
  try { fs.rmSync(taskFile(id), { force: true }); } catch { /* ignore */ }
  return task;
}

function startSolveTask(id, options = {}) {
  const root = bankRoot();
  const dir = path.join(root, 'bank', id);
  if (!fs.existsSync(path.join(dir, 'q.tex'))) throw new Error('题目不存在');
  const store = readExternalStore();
  const provider = (store.providers || []).find((entry) => entry.enabled !== false);
  if (!provider) throw new Error('没有可用的外部模型：先在设置里填一个 provider 和 Key');
  recoverTasks();
  const existing = [...solveTasks.values()].find((task) => task.bankRoot === root && task.bankId === id && (task.status === 'queued' || task.status === 'running'));
  if (existing) return existing;
  const now = Date.now();
  const task = { id: randomUUID(), bankId: id, bankRoot: root, status: 'queued', stage: '排队中', progress: 0, stats: null, error: null, startedAt: now, finishedAt: null, updatedAt: now };
  solveTasks.set(task.id, task);
  saveTask(task);
  Promise.resolve().then(async () => {
    let lastSaved = 0;
    const touch = (force = false) => {
      task.updatedAt = Date.now();
      if (!force && task.updatedAt - lastSaved < 500) return;
      lastSaved = task.updatedAt;
      saveTask(task);
    };
    task.status = 'running'; task.stage = '准备题目'; task.progress = 5;
    touch(true);
    try {
      const tex = fs.readFileSync(path.join(dir, 'q.tex'), 'utf8');
      const figures = readFigures(dir);
      const solved = await modelSolve({ tex, type: metaType(dir), providerId: provider.id, figures, noCache: options.noCache === true }, {
        onProgress: (next) => {
          if (task.status === 'cancelled' || task.status !== 'running') return;
          task.progress = next.percent; task.stage = next.stage;
          touch();
        }
      });
      if (task.status === 'cancelled') return;
      if (bankRoot() !== root) throw new Error('题库根已切换，任务中断');
      // 模型不认识题号，validate.py 会填 "draft"；split.py 靠它当 bank_id，必须改回真实题号。
      solved.result.id = id;
      const out = ensureKeyDir(id);
      fs.writeFileSync(path.join(out, 'solution.json'), JSON.stringify(solved.result, null, 2));
      await buildDraft(id);
      const draft = JSON.parse(fs.readFileSync(path.join(out, 'draft.json'), 'utf8'));
      task.stats = {
        subs: (draft.subs || []).length,
        expectedSubs: draft.expected_subs ?? null,
        lines: (draft.subs || []).reduce((sum, sub) => sum + (sub.lines || []).length, 0),
        points: (draft.subs || []).reduce((sum, sub) => sum + (sub.lines || []).filter((line) => line.is_point).length, 0),
        warn: draft.warn || ''
      };
      if (task.stats.expectedSubs !== null && task.stats.subs !== task.stats.expectedSubs) {
        task.stats.warn = task.stats.warn || `题干有 ${task.stats.expectedSubs} 问，解析只拆出 ${task.stats.subs} 问`;
      }
      task.status = 'done'; task.stage = '完成'; task.progress = 100;
      task.finishedAt = Date.now();
      touch(true);
    } catch (error) {
      if (task.status === 'cancelled') return;
      task.status = 'failed'; task.stage = '失败'; task.error = String(error?.message ?? error);
      task.finishedAt = Date.now();
      touch(true);
    }
  });
  return task;
}

/* ------------------------------ 复核编辑器 ------------------------------ */

const keyServer = { child: null, url: '', base: '', port: 0, dir: '' };

function stopEditor() {
  if (keyServer.child) { try { keyServer.child.kill('SIGTERM'); } catch { /* 已退出 */ } }
  keyServer.child = null; keyServer.url = ''; keyServer.base = ''; keyServer.dir = '';
}

/** 复核编辑器会话状态（不计入异步任务，作为系统运行态呈现）。 */
function editorSessionView() {
  const running = Boolean(keyServer.child && keyServer.base);
  return {
    running,
    url: running ? keyServer.url || '' : '',
    dir: keyServer.dir || '',
    port: keyServer.port || 0
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

async function waitReady(url, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${String(url).replace(/\/$/, '')}/api/items`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/** 批次视图目录：只软链本批次的题，冻结写入仍落在真正的 keys 目录。 */
export async function prepareScope(ids) {
  const scope = crypto.createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 12);
  const dir = path.join(editorRoot(), scope);
  fs.mkdirSync(dir, { recursive: true });
  const visible = [];
  const missing = [];
  for (const id of ids) {
    const ok = await ensureDraft(id);
    if (!ok) { missing.push(id); continue; }
    const target = path.join(keysRoot(), id);
    const link = path.join(dir, id);
    try { fs.rmSync(link, { force: true }); } catch { /* ignore */ }
    try { fs.symlinkSync(target, link, 'dir'); visible.push(id); } catch { missing.push(id); }
  }
  return { dir, visible, missing };
}

/** 同一批次复用进程，但「先打开哪道题」每次都要按本次请求算，不能沿用第一次的 URL。 */
export function pickOpenId(openId, visible) {
  if (visible.includes(openId)) return openId;
  return visible.length === 1 ? visible[0] : '';
}
function editorUrl(openId, visible) {
  const open = pickOpenId(openId, visible);
  // 相对地址：局域网访问时不能把 127.0.0.1 发给 iPad。页面与 /api 都从主服务反代。
  const base = `${PREFIX}/editor/`;
  return open ? `${base}?open=${encodeURIComponent(open)}` : base;
}

async function startEditor(ids, openId = '') {
  const { dir, visible, missing } = await prepareScope(ids);
  if (visible.length === 0) throw new Error('本批次还没有可复核的题：先在列表里点「AI解析」生成草稿。');
  if (keyServer.child && keyServer.dir === dir && keyServer.port) {
    const alive = await waitReady(keyServer.base, 1500);
    if (alive) return { url: editorUrl(openId, visible), visible, missing, reused: true };
    stopEditor();
  }
  if (keyServer.dir && keyServer.dir !== dir) { try { fs.rmSync(keyServer.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  stopEditor();
  const port = await freePort();
  const child = spawn(py(), [path.join(KEY, 'scripts', 'keyserver.py'), '--keys', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  child.on('exit', () => { if (keyServer.child === child) { keyServer.child = null; keyServer.url = ''; keyServer.base = ''; keyServer.dir = ''; } });
  // 单题批次直接打开那道题，别让人对着空编辑器再怀疑一次「是不是坏了」。
  keyServer.child = child; keyServer.port = port; keyServer.dir = dir; keyServer.base = `http://127.0.0.1:${port}`;
  keyServer.url = editorUrl(openId, visible);
  const ready = await waitReady(keyServer.base);
  if (!ready) { stopEditor(); throw new Error(`复核编辑器没起来：${log.slice(-800) || '无输出'}`); }
  return { url: keyServer.url, visible, missing, reused: false };
}

/* --------------------------------- 路由 --------------------------------- */

export function registerJudgeKeys(ctx) {
  recoverTasks();
  // App 退出时别把 keyserver 留成孤儿进程。
  process.once('exit', () => { if (keyServer.child) { try { keyServer.child.kill(); } catch { /* 已退出 */ } } });
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/editor`, method: 'GET',
    handler: async (req, res) => {
      try {
        const ids = (new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter((id) => id !== '' && safeId(id));
        if (ids.length === 0) { json(res, 400, { ok: false, error: '缺少题号：先双击一条出卡记录进入本批次。' }); return; }
        const open = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('open') || '';
        json(res, 200, { ok: true, ...(await startEditor(ids, safeId(open) ? open : '')) });
      } catch (error) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    }
  }), 'judge keys editor');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: `${PREFIX}/editor`,
    handler: async (req, res) => {
      if (!keyServer.base) { json(res, 409, { ok: false, error: '复核编辑器还没启动' }); return; }
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const basePath = `${PREFIX}/editor/`;
        const rest = url.pathname.slice(basePath.length);
        const target = `${keyServer.base}/${rest}${url.search}`;
        let body;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          body = Buffer.concat(chunks);
        }
        const headers = { accept: req.headers.accept || 'application/json' };
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
        const upstream = await fetch(target, { method: req.method, headers, body });
        let buffer = Buffer.from(await upstream.arrayBuffer());
        const type = upstream.headers.get('content-type') || 'application/octet-stream';
        if (rest === '' && type.includes('text/html')) {
          buffer = Buffer.from(buffer.toString('utf8').replace(/(["'])\/api\//g, `$1${basePath}api/`), 'utf8');
        }
        res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(buffer);
      } catch (error) {
        json(res, 502, { ok: false, error: `复核编辑器代理失败：${String(error?.message ?? error)}` });
      }
    }
  }), 'judge keys editor proxy');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/editor/status`, method: 'GET',
    handler: async (req, res) => { json(res, 200, { ok: true, session: editorSessionView() }); }
  }), 'judge keys editor status');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/editor/close`, method: 'POST',
    handler: async (req, res) => { const dir = keyServer.dir; stopEditor(); if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } json(res, 200, { ok: true }); }
  }), 'judge keys editor close');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/task`, method: 'GET',
    handler: async (req, res) => {
      const id = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('id') || '';
      const task = getSolveTask(id);
      if (!task) { json(res, 404, { ok: false, error: '解析任务不存在或已过期' }); return; }
      json(res, 200, { ok: true, task: taskView(task) });
    }
  }), 'judge keys solve task');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/tasks`, method: 'GET',
    handler: async (req, res) => {
      const tasks = listSolveTasks().map(taskView);
      json(res, 200, { ok: true, tasks, total: tasks.length });
    }
  }), 'judge keys solve tasks list');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: `${PREFIX}/tasks`,
    handler: async (req, res) => {
      const rest = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(`${PREFIX}/tasks/`.length).split('/');
      const id = decodeURIComponent(rest[0] || '');
      if (!TASK_ID_RE.test(id)) { json(res, 404, { ok: false, code: 'not-found', error: '解析任务不存在' }); return; }
      if (req.method === 'POST' && rest[1] === 'cancel') {
        try {
          const task = cancelSolveTask(id);
          if (!task) { json(res, 404, { ok: false, code: 'not-found', error: '解析任务不存在' }); return; }
          json(res, 200, { ok: true, task: taskView(task) });
        } catch (error) {
          json(res, error?.code === 'job-not-cancelable' ? 409 : 400, { ok: false, code: error?.code ?? 'cancel-failed', error: String(error?.message ?? error) });
        }
        return;
      }
      if (req.method === 'DELETE') {
        try {
          const removed = removeSolveTask(id);
          if (!removed) { json(res, 404, { ok: false, code: 'not-found', error: '解析任务不存在' }); return; }
          json(res, 200, { ok: true, task: taskView(removed) });
        } catch (error) {
          json(res, error?.code === 'job-active' ? 409 : 400, { ok: false, code: error?.code ?? 'delete-failed', error: String(error?.message ?? error) });
        }
        return;
      }
      if (req.method === 'GET') {
        const task = getSolveTask(id);
        if (!task) { json(res, 404, { ok: false, code: 'not-found', error: '解析任务不存在' }); return; }
        json(res, 200, { ok: true, task: taskView(task) });
        return;
      }
      json(res, 405, { ok: false, code: 'method-not-allowed', error: '只支持 GET/POST/DELETE' });
    }
  }), 'judge keys solve task actions');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: PREFIX, method: 'GET',
    handler: async (req, res) => {
      const ids = (new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter((id) => id !== '' && safeId(id));
      json(res, 200, { ok: true, keys: ids.map(status) });
    }
  }), 'judge keys list');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: PREFIX,
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rest = url.pathname.slice(PREFIX.length + 1).split('/');
      const id = decodeURIComponent(rest[0] || '');
      if (!safeId(id)) { json(res, 400, { ok: false, error: '题号不合法' }); return; }
      const action = rest[1] ?? '';

      if (action === 'solve') {
        try {
          const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
          const task = startSolveTask(id, { noCache: body.noCache === true });
          json(res, 202, { ok: true, task: taskView(task) });
        } catch (error) { json(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'solve-failed', error: String(error?.message ?? error) }); }
        return;
      }

      if (action === 'freeze') {
        try {
          const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
          const dir = ensureKeyDir(id);
          if (!fs.existsSync(path.join(dir, 'draft.json'))) throw new Error('没有可冻结的 draft');
          await run([path.join(KEY, 'scripts', 'freeze.py'), path.join(dir, 'draft.json'), '--by', String(body.by || '未署名'), ...(body.force === true ? ['--force'] : [])]);
          const solutionFile = solutionPathOf(id);
          let marked = false;
          if (solutionFile) {
            await run([path.join(SOLVE, 'scripts', 'apply.py'), path.join(bankRoot(), 'bank', id), solutionFile]);
            marked = await markAiAnswer(req, id);
          }
          json(res, 200, { ok: true, id, frozen: true, backfilled: Boolean(solutionFile), marked });
        } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
        return;
      }

      if (action === 'run') {
        try {
          const solutionFile = solutionPathOf(id);
          if (!solutionFile) throw new Error('没有 AI 解析结果可回填');
          await run([path.join(SOLVE, 'scripts', 'apply.py'), path.join(bankRoot(), 'bank', id), solutionFile]);
          const marked = await markAiAnswer(req, id);
          json(res, 200, { ok: true, id, marked });
        } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
        return;
      }

      json(res, 200, { ok: true, key: status(id) });
    }
  }), 'judge keys item/backfill');

  const adapter = {
    type: 'judge-keys',
    hasPerJobDir: false,
    dirOf: () => null,
    list: () => listSolveTasks().map(taskRecord),
    get: (id) => { const task = getSolveTask(id); return task ? taskRecord(task) : null; },
    cancel: (id) => { const task = cancelSolveTask(id); return task ? taskRecord(task) : null; },
    remove: (id) => removeSolveTask(id),
    capabilities(job) {
      const statusValue = normalizeJobStatus(job?.status);
      return normalizeCapabilities({
        cancel: isUnfinishedJob(statusValue),
        delete: !isUnfinishedJob(statusValue)
      });
    }
  };
  return { PREFIX, adapter };
}
