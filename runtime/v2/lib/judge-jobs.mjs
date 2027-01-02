/**
 * AI 判卷宿主接口：只调度 vendored Python，不改判分逻辑。
 *
 * 数据根：bankRoot/工具箱/judge/<key>/
 *   sheets.json           由 scans/<key>/out/manifest.json 切卷而来
 *   runs/<key>/req-*.json 拼好的判分请求
 *   judgments/<key>/*.json 判定结果
 *   stats.json            L1 批次统计
 *   bank/<id>/_stats/judging.json  L2 题目统计（另写）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { readJsonBody } from './http-body.mjs';
import { writeJsonAtomic, isUnfinishedJob, normalizeJobStatus, normalizeCapabilities } from './job-protocol.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-judge');
const PREFIX = '/physics-bank-v2/judge';
const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const judgeRootOf = (root = bankRoot()) => path.join(root, '工具箱', 'judge');
const taskRoot = () => judgeRootOf(bankRoot());
const scansRoot = () => path.join(taskRoot(), 'scans');
const keysRoot = () => path.join(taskRoot(), 'keys');

const jobs = new Map();
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const body = (req) => readJsonBody(req, { limit: 4 * 1024 * 1024 });
function pythonBin() { return platform.pythonBin(); }

/** key 优先用环境/文件；没有就沿用 App 里配置的 DeepSeek provider（Key 不下发前端）。 */
function keyValue() {
  if (String(process.env.DEEPSEEK_API_KEY || '').trim() !== '') return String(process.env.DEEPSEEK_API_KEY).trim();
  try { const text = fs.readFileSync(path.join((process.env.HOME || process.env.USERPROFILE || ''), '.config', 'keyanke', 'deepseek.key'), 'utf8').trim(); if (text) return text; } catch { /* 没配置 */ }
  try {
    const home = process.env.DSH_HOME || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh');
    const store = JSON.parse(fs.readFileSync(path.join(home, 'physics-bank-v2', 'external-models.json'), 'utf8'));
    const provider = (store.providers || []).find((item) => item && item.enabled !== false && item.apiKey && /deepseek/i.test(`${item.baseUrl || ''} ${item.name || ''} ${item.model || ''}`));
    if (provider) return String(provider.apiKey);
  } catch { /* 没配置 */ }
  return '';
}

function jobFilePath(id, root = taskRoot()) { return path.join(root, `${id}.json`); }
function jobFilePathIn(job) { return jobFilePath(job.id, judgeRootOf(job.bankRoot || bankRoot())); }
function save(job) {
  const { child, ...plain } = job;
  writeJsonAtomic(jobFilePathIn(job), plain);
}
function jobTitleOf(job) { return `判卷 ${job?.tag || job?.scanKey || job?.id || ''}`.trim(); }
function view(job) { return { id: job.id, title: jobTitleOf(job), tag: job.tag, scanKey: job.scanKey, command: job.command, thinking: job.thinking, status: job.status, stage: job.stage, progress: job.progress, error: job.error ?? null, createdAt: job.createdAt, updatedAt: job.updatedAt, dataRoot: job.dataRoot, counts: job.counts ?? null }; }
function activeLiveJob(id) {
  const live = jobs.get(id) ?? null;
  return live && live.bankRoot === bankRoot() ? live : null;
}
function readJobFile(id, root = taskRoot()) {
  try {
    const job = JSON.parse(fs.readFileSync(jobFilePath(id, root), 'utf8'));
    return job && typeof job === 'object' ? job : null;
  } catch { return null; }
}
/** 启动/换根恢复：磁盘上 running/queued 但进程里没有对应活跃任务 → 标失败。 */
function recoverStoredJob(job) {
  const live = activeLiveJob(job.id);
  if (live) return live;
  if (job.status === 'running' || job.status === 'queued') {
    job.status = 'failed'; job.stage = '应用重启中断'; job.error = '应用重启中断，请重试';
    job.updatedAt = new Date().toISOString(); save(job);
  }
  return job;
}
function listStoredJobs() {
  const root = taskRoot();
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => n.startsWith('judge-') && n.endsWith('.json')); } catch { /* 目录还没建 */ }
  return names.map((name) => {
    const job = readJobFile(name.slice(0, -5), root);
    return job ? recoverStoredJob(job) : null;
  }).filter(Boolean).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}
function getStoredJob(id) {
  if (!/^judge-[A-Za-z0-9._-]+$/.test(String(id ?? ''))) return null;
  const live = activeLiveJob(id);
  if (live) return live;
  const job = readJobFile(id);
  if (!job) return null;
  jobs.set(id, job);
  return recoverStoredJob(job);
}
function cancelStoredJob(id) {
  const job = getStoredJob(id);
  if (!job) return null;
  if (!isUnfinishedJob(job.status)) throw Object.assign(new Error('任务不可取消'), { code: 'job-not-cancelable' });
  try { job.child?.kill('SIGKILL'); } catch { /* 已退出 */ }
  job.status = 'cancelled'; job.stage = '已取消'; job.error = job.error || '任务已取消';
  job.updatedAt = new Date().toISOString(); save(job);
  return job;
}
function removeStoredJob(id) {
  const job = getStoredJob(id);
  if (!job) return null;
  if (isUnfinishedJob(job.status)) throw Object.assign(new Error('运行中任务不能删除'), { code: 'job-active' });
  try { fs.rmSync(jobFilePathIn(job), { force: true }); } catch { /* ignore */ }
  jobs.delete(id);
  return job;
}
function refreshJobsFromDisk() {
  for (const job of listStoredJobs()) if (!jobs.has(job.id)) jobs.set(job.id, job);
}
refreshJobsFromDisk();

/* ----------------------------- 切卷 / 判分 ----------------------------- */

function prepareSheets(job) {
  const manifest = path.join(scansRoot(), job.scanKey, 'out', 'manifest.json');
  if (!fs.existsSync(manifest)) throw new Error('这批题还没有上传答题卡（manifest 不存在）');
  const dataRoot = path.join(taskRoot(), job.scanKey);
  fs.mkdirSync(dataRoot, { recursive: true });
  const sheets = path.join(dataRoot, 'sheets.json');
  const result = spawnSync(pythonBin(), [path.join(VENDOR, 'lib', 'sheets.py'), manifest, '-o', sheets], { cwd: VENDOR, encoding: 'utf8' });
  if (result.status !== 0 || !fs.existsSync(sheets)) throw new Error(`切卷失败：${String(result.stderr || result.stdout || '').slice(-800) || `退出 ${result.status}`}`);
  const match = /(\d+)\s*份卷子/.exec(result.stdout || '');
  job.sheetsCount = match ? Number(match[1]) : null;
  return { dataRoot, sheets };
}

function runJob(job) {
  let prepared;
  try { prepared = prepareSheets(job); } catch (error) { job.status = 'failed'; job.stage = '切卷失败'; job.error = String(error?.message ?? error); save(job); return; }
  job.dataRoot = prepared.dataRoot;
  job.sheets = prepared.sheets;
  fs.mkdirSync(path.join(job.dataRoot, 'runs'), { recursive: true });
  fs.mkdirSync(path.join(job.dataRoot, 'judgments'), { recursive: true });

  const args = [path.join(VENDOR, 'run.py'), job.command, '--tag', job.tag, '--sheets', job.sheets];
  args.push('--bank', path.join(job.bankRoot, 'bank'));
  args.push('--key-dir', keysRoot());
  if (job.thinking) args.push('--thinking', job.thinking);
  if (job.workers) args.push('--workers', String(job.workers));

  const env = { ...process.env, KC_JUDGE_DATA: job.dataRoot };
  const key = keyValue(); if (key) env.DEEPSEEK_API_KEY = key;

  job.status = 'running'; job.stage = job.command === 'all' ? '切卷/拼请求' : job.command; job.progress = 5; save(job);
  const child = spawn(pythonBin(), args, { cwd: VENDOR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let lines = 0;
  const bump = (chunk) => {
    output += chunk;
    const text = String(chunk);
    lines += (text.match(/\n/g) || []).length;
    job.progress = Math.min(94, job.progress + 1);
    if (/待判|请求 →|✓ g\d+/.test(text)) job.stage = '判分';
    if (/校验|check/.test(text)) job.stage = '校验';
  };
  child.stdout.on('data', bump);
  child.stderr.on('data', bump);
  child.on('error', (error) => { job.status = 'failed'; job.error = `启动判分失败：${error?.message ?? error}`; save(job); });
  child.on('close', (code) => {
    const judgments = judgmentFiles(job.scanKey);
    job.counts = { judgments: judgments.length, sheets: job.sheetsCount ?? null };
    job.output = output.slice(-12000);
    if (code === 0 || judgments.length > 0) {
      job.status = code === 0 ? 'done' : 'partial';
      job.stage = code === 0 ? '完成' : '部分完成';
      job.error = code === 0 ? null : `退出 ${code}，已产出 ${judgments.length} 份判定`;
    } else {
      job.status = 'failed'; job.stage = '失败'; job.error = output.slice(-2000) || `Python 退出 ${code}`;
    }
    job.progress = 100; job.updatedAt = new Date().toISOString(); save(job);
    try { const stats = computeStats(job.scanKey); writeStats(job.scanKey, stats); job.stats = stats; save(job); } catch (error) { job.statsError = String(error?.message ?? error); save(job); }
  });
  job.child = child;
}

/* -------------------------------- 统计 -------------------------------- */

function judgmentDir(key) { return path.join(taskRoot(), key, 'judgments', key); }
function judgmentFiles(key) {
  const dir = judgmentDir(key);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.startsWith('_')).map((name) => path.join(dir, name));
}

export function computeStats(key) {
  const files = judgmentFiles(key);
  const rows = [];
  for (const file of files) {
    try { rows.push(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* 坏文件跳过 */ }
  }
  const byQuestion = {};
  const byStudent = {};
  let subsTotal = 0;
  let correct = 0;
  let needsHuman = 0;
  for (const row of rows) {
    const subs = Array.isArray(row.subs) ? row.subs : [];
    const rowCorrect = subs.filter((sub) => sub.verdict === 'correct').length;
    subsTotal += subs.length;
    correct += rowCorrect;
    if (row.needs_human === true) needsHuman += 1;
    const q = byQuestion[row.bank_id] ?? (byQuestion[row.bank_id] = { bank_id: row.bank_id, attempts: 0, subs_total: 0, correct: 0, rate: null });
    q.attempts += 1; q.subs_total += subs.length; q.correct += rowCorrect;
    const student = (row.meta && row.meta.student) || '未识别';
    const s = byStudent[student] ?? (byStudent[student] = { student, attempts: 0, subs_total: 0, correct: 0, rate: null });
    s.attempts += 1; s.subs_total += subs.length; s.correct += rowCorrect;
  }
  for (const item of [...Object.values(byQuestion), ...Object.values(byStudent)]) item.rate = item.subs_total > 0 ? Number((item.correct / item.subs_total).toFixed(4)) : null;
  return {
    schema: 'kc.stats.judging/1',
    key,
    generated_at: new Date().toISOString(),
    students: rows.length,
    questions: Object.keys(byQuestion).length,
    subs_total: subsTotal,
    correct,
    rate: subsTotal > 0 ? Number((correct / subsTotal).toFixed(4)) : null,
    needs_human: needsHuman,
    by_question: Object.values(byQuestion).sort((a, b) => String(a.bank_id).localeCompare(String(b.bank_id))),
    by_student: Object.values(byStudent).sort((a, b) => String(a.student).localeCompare(String(b.student)))
  };
}

/** L1 写批次 stats.json；L2 写 bank/<id>/_stats/judging.json（不碰 meta.yml / q.tex）。 */
function writeStats(key, stats) {
  const dataRoot = path.join(taskRoot(), key);
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'stats.json'), JSON.stringify(stats, null, 2));
  const at = stats.generated_at;
  for (const question of stats.by_question) {
    const dir = path.join(bankRoot(), 'bank', question.bank_id, '_stats');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'judging.json');
    let doc = { schema: 'kc.stats.question/1', bank_id: question.bank_id, runs: {}, aggregate: null };
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 新文件 */ }
    doc.schema = 'kc.stats.question/1'; doc.bank_id = question.bank_id;
    doc.runs = doc.runs || {};
    doc.runs[key] = { at, attempts: question.attempts, subs_total: question.subs_total, correct: question.correct, rate: question.rate };
    const runs = Object.values(doc.runs);
    const attempts = runs.reduce((sum, run) => sum + (run.attempts || 0), 0);
    const subs = runs.reduce((sum, run) => sum + (run.subs_total || 0), 0);
    const ok = runs.reduce((sum, run) => sum + (run.correct || 0), 0);
    doc.aggregate = { attempts, subs_total: subs, correct: ok, rate: subs > 0 ? Number((ok / subs).toFixed(4)) : null };
    doc.updated_at = at;
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  }
}

function resultsOf(key) {
  const rows = judgmentFiles(key).map((file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }).filter(Boolean);
  let failed = [];
  const failFile = path.join(judgmentDir(key), '_failed.json');
  try { failed = JSON.parse(fs.readFileSync(failFile, 'utf8')); } catch { /* 没有失败 */ }
  let sheets = null;
  try { sheets = JSON.parse(fs.readFileSync(path.join(taskRoot(), key, 'sheets.json'), 'utf8')); } catch { /* 还没切卷 */ }
  const stats = (() => { try { return JSON.parse(fs.readFileSync(path.join(taskRoot(), key, 'stats.json'), 'utf8')); } catch { return computeStats(key); } })();
  return { ok: true, key, stats, rows, failed, sheets: sheets ? { total: sheets.total, sheets: (sheets.sheets || []).map((sheet) => ({ group_id: sheet.group_id, bank_id: sheet.bank_id, no: sheet.no, student: sheet.student })) } : null };
}

/* --------------------------------- 路由 --------------------------------- */

export function registerJudge(ctx) {
  refreshJobsFromDisk();
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/health`, method: 'GET',
    handler: async (req, res) => {
      const keys = (() => { try { return fs.readdirSync(path.join(VENDOR, 'data', 'keys')); } catch { return []; } })();
      json(res, 200, { ok: true, python: pythonBin(), prompt_version: 'judge.v1.5', keys: keys.length, key_present: Boolean(keyValue()), judge_version: (() => { try { const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'package.json'), 'utf8')); return typeof pkg.version === 'string' ? pkg.version : ''; } catch { return ''; } })() });
    }
  }), 'judge: health');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/batches`, method: 'GET',
    handler: async (req, res) => {
      const root = taskRoot(); const batches = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ id: e.name, path: path.join(root, e.name) })) : [];
      json(res, 200, { ok: true, batches });
    }
  }), 'judge: batches');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/jobs`, method: 'POST',
    handler: async (req, res) => {
      try {
        const data = await body(req);
        const scanKey = String(data.scanKey || '');
        const tag = (scanKey !== '' ? scanKey : String(data.tag || '')).replace(/[^\w.-]/g, '_').slice(0, 80);
        if (!tag) { json(res, 400, { ok: false, error: '缺少 tag / scanKey' }); return; }
        if (scanKey !== '' && !/^[a-f0-9]{12}$/.test(scanKey)) { json(res, 400, { ok: false, error: 'scanKey 不合法' }); return; }
        const command = ['prep', 'grade', 'verify', 'all'].includes(data.command) ? data.command : 'all';
        const thinking = data.thinking === 'disabled' ? 'disabled' : 'enabled';
        const workers = Math.max(1, Math.min(8, Number(data.workers) || 3));
        if (!keyValue() && command !== 'prep' && command !== 'verify') { json(res, 400, { ok: false, error: '没有可用的 DeepSeek Key：在设置里配一个 provider，或写 ~/.config/keyanke/deepseek.key', code: 'no-key' }); return; }
        const existing = [...jobs.values()].find((job) => job.bankRoot === bankRoot() && job.tag === tag && (job.status === 'running' || job.status === 'queued'));
        if (existing) { json(res, 202, { ok: true, job: view(existing) }); return; }
        const id = `judge-${randomUUID().slice(0, 8)}`;
        const dataRoot = path.join(taskRoot(), tag);
        const job = { id, tag, scanKey, command, thinking, workers, dataRoot, bankRoot: bankRoot(), status: 'queued', stage: '排队中', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        jobs.set(id, job); save(job);
        setTimeout(() => runJob(job), 0);
        json(res, 202, { ok: true, job: view(job) });
      } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
    }
  }), 'judge: create');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/jobs`, method: 'GET',
    handler: async (req, res) => {
      json(res, 200, { ok: true, jobs: listStoredJobs().map(view) });
    }
  }), 'judge: jobs list');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: `${PREFIX}/jobs`,
    handler: async (req, res) => {
      const rest = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(`${PREFIX}/jobs/`.length).split('/');
      const id = decodeURIComponent(rest[0] || ''); const job = getStoredJob(id);
      if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
      if (req.method === 'POST' && rest[1] === 'cancel') { const cancelled = cancelStoredJob(id); json(res, 200, { ok: true, job: view(cancelled) }); return; }
      json(res, 200, { ok: true, job: view(job) });
    }
  }), 'judge: get/cancel');

ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/question-stats`, method: 'GET',
    handler: async (req, res) => {
      const ids = (new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter((id) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id));
      const stats = {};
      for (const id of ids) {
        try {
          const doc = JSON.parse(fs.readFileSync(path.join(bankRoot(), 'bank', id, '_stats', 'judging.json'), 'utf8'));
          const aggregate = doc.aggregate || {};
          stats[id] = { attempts: aggregate.attempts ?? 0, subs_total: aggregate.subs_total ?? 0, correct: aggregate.correct ?? 0, rate: typeof aggregate.rate === 'number' ? aggregate.rate : null, updated_at: doc.updated_at || null };
        } catch { /* 没判过 */ }
      }
      json(res, 200, { ok: true, stats });
    }
  }), 'judge: question stats');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/results`, method: 'GET',
    handler: async (req, res) => {
      const key = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('key') || '';
      if (!/^[a-f0-9]{12}$/.test(key)) { json(res, 400, { ok: false, error: 'key 不合法' }); return; }
      json(res, 200, resultsOf(key));
    }
  }), 'judge: results');

  const adapter = {
    type: 'judge',
    hasPerJobDir: false,
    dirOf: () => null,
    list: () => listStoredJobs().map((job) => ({ ...job, title: jobTitleOf(job) })),
    get: (id) => { const job = getStoredJob(id); return job ? { ...job, title: jobTitleOf(job) } : null; },
    cancel: (id) => cancelStoredJob(id),
    remove: (id) => removeStoredJob(id),
    capabilities(job) {
      const status = normalizeJobStatus(job?.status);
      return normalizeCapabilities({
        cancel: isUnfinishedJob(status),
        delete: !isUnfinishedJob(status)
      });
    }
  };
  return { PREFIX, adapter };
}
