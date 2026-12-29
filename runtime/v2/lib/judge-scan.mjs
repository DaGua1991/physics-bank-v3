/**
 * 上传答题卡（PDF）→ 存储 → 检测/切图。
 *
 * 只做「宿主 + 任务」：真正的几何检测在 vendor/gua-card-scan/preprocess.py（确定性，不含 AI）。
 * 产物根：bankRoot/工具箱/judge/scans/<key>/
 *   key = sha1(排序后的题号) 前 12 位：同一批题反复上传会覆盖同一个 key。
 */
import fs from 'node:fs';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic, isUnfinishedJob, normalizeJobStatus, normalizeCapabilities } from './job-protocol.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCAN = path.resolve(HERE, '..', 'vendor', 'gua-card-scan');
const DEPS_SCRIPT = path.resolve(HERE, '..', '..', '..', 'scripts', 'deps-python.sh');
// Windows 没有 /bin/sh：改用 Node 实现的 deps-python.cjs（scripts/deps-python.cmd 同入口）。
const DEPS_SCRIPT_WIN = path.resolve(HERE, '..', '..', '..', 'scripts', 'deps-python.cjs');
const DEPS_HINT = process.platform === 'win32' ? 'scripts\\deps-python.cmd' : 'scripts/deps-python.sh';
const PREFIX = '/physics-bank-v2/judge/scans';
const MAX_UPLOAD = 200 * 1024 * 1024;

const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const scansRoot = () => path.join(bankRoot(), '工具箱', 'judge', 'scans');
// 扫描运行环境统一用项目公共依赖 deps/python（scripts/deps-python.sh 维护），
// 不在题库目录内自建 venv。
const SCAN_MODULES = ['numpy', 'scipy', 'PIL', 'pymupdf', 'zxingcpp'];
const scanPython = () => platform.pythonBinWith(SCAN_MODULES);

const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
export const keyOf = (ids) => crypto.createHash('sha1').update([...ids].sort().join(',')).digest('hex').slice(0, 12);
const safeId = (id) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(id ?? '')) && !String(id).includes('..');

function metaPath(key) { return path.join(scansRoot(), key, 'meta.json'); }
function readMeta(key) { try { return JSON.parse(fs.readFileSync(metaPath(key), 'utf8')); } catch { return null; } }
function saveMeta(meta) { writeJsonAtomic(metaPath(meta.key), meta); }

/** 判分数据存在就不许覆盖答题卡（后续接入判分后按 tag=key 落盘）。 */
function isGraded(key) {
  const dir = path.join(bankRoot(), '工具箱', 'judge', key);
  try {
    if (fs.existsSync(path.join(dir, 'graded.json'))) return true;
    // run.py 的判定在 judgments/<tag>/*.json，tag 就是 key，所以要往下钻一层。
    const stack = [path.join(dir, 'judgments')];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!fs.existsSync(current)) continue;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.isDirectory()) { stack.push(path.join(current, entry.name)); continue; }
        if (entry.name.endsWith('.json') && !entry.name.startsWith('_')) return true;
      }
    }
  } catch { /* ignore */ }
  return false;
}

function readManifest(key) { try { return JSON.parse(fs.readFileSync(path.join(scansRoot(), key, 'out', 'manifest.json'), 'utf8')); } catch { return null; } }

function summaryOf(key) {
  const meta = readMeta(key);
  if (!meta) return null;
  const manifest = readManifest(key);
  const out = { ...meta, graded: isGraded(key) };
  if (manifest) {
    out.pages = manifest.total ?? out.pages;
    out.ok = manifest.ok ?? out.ok;
    out.cards = (manifest.cards || []).length;
    out.students = (manifest.students || []).length;
    out.warnings = (manifest.pages || []).filter((page) => page.ok !== true).length;
  }
  return out;
}

/* ------------------------------- 运行环境 ------------------------------- */

const runtime = { status: 'idle', log: '', startedAt: 0 };

function runtimeReady() {
  try { return Boolean(scanPython()); } catch { return false; }
}

function runtimeView() {
  return { status: runtime.status, ready: runtimeReady(), python: scanPython() || '', log: runtime.log.slice(-4000), startedAt: runtime.startedAt };
}

/** 公共依赖就绪检查；未就绪时调用 scripts/deps-python.sh 安装到 deps/python/site-packages。 */
function startRuntime() {
  if (runtime.status === 'running') return runtimeView();
  if (runtimeReady()) { runtime.status = 'ready'; return runtimeView(); }
  runtime.status = 'running'; runtime.log = '安装项目公共依赖 deps/python …\n'; runtime.startedAt = Date.now();
  const child = process.platform === 'win32'
    ? spawn(process.execPath, [DEPS_SCRIPT_WIN], { cwd: path.dirname(DEPS_SCRIPT_WIN), env: process.env })
    : spawn('/bin/sh', [DEPS_SCRIPT], { cwd: path.dirname(DEPS_SCRIPT), env: process.env });
  child.stdout.on('data', (chunk) => { runtime.log += chunk; });
  child.stderr.on('data', (chunk) => { runtime.log += chunk; });
  child.on('error', (error) => { runtime.status = 'failed'; runtime.log += `\n失败：${error?.message ?? error}\n`; });
  child.on('close', (code) => {
    if (code === 0 && runtimeReady()) { runtime.status = 'ready'; runtime.log += '\n运行环境就绪\n'; }
    else { runtime.status = 'failed'; runtime.log += `\n失败：公共依赖安装退出 ${code}（请手动执行 ${DEPS_HINT}）\n`; }
  });
  return runtimeView();
}

/* -------------------------------- 上传任务 -------------------------------- */

const jobs = new Map();
const activeScans = new Map();

function saveJob(key) { const job = jobs.get(key); if (job) saveMeta(job); }

function startScan(key) {
  const dir = path.join(scansRoot(), key);
  const source = path.join(dir, 'source.pdf');
  const out = path.join(dir, 'out');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const meta = readMeta(key) || { key };
  Object.assign(meta, { status: 'running', stage: '检测与切图', startedAt: new Date().toISOString(), error: null, log: '' });
  saveMeta(meta); jobs.set(key, meta);
  const python = scanPython();
  if (!python) {
    meta.status = 'failed'; meta.stage = '失败';
    meta.error = `扫描运行环境未就绪：请先执行 ${DEPS_HINT}（或点「准备扫描环境」）安装项目公共依赖`;
    meta.finishedAt = new Date().toISOString(); saveMeta(meta); jobs.delete(key);
    return;
  }
  const child = spawn(python, [path.join(SCAN, 'preprocess.py'), '--in', source, '--out', out, '--keep-pages'], { cwd: SCAN, stdio: ['ignore', 'pipe', 'pipe'] });
  activeScans.set(key, child);
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  child.on('error', (error) => {
    if (activeScans.get(key) === child) activeScans.delete(key);
    if (meta.status === 'cancelled') return;
    meta.status = 'failed'; meta.stage = '失败'; meta.error = `启动扫描失败：${error?.message ?? error}`; meta.log = log.slice(-8000); saveMeta(meta);
  });
  child.on('close', (code) => {
    if (activeScans.get(key) === child) activeScans.delete(key);
    const manifest = readManifest(key);
    meta.log = log.slice(-8000);
    if (meta.status === 'cancelled') {
      meta.finishedAt = meta.finishedAt || new Date().toISOString(); saveMeta(meta); jobs.delete(key);
      return;
    }
    if (manifest) {
      meta.status = 'done'; meta.stage = '完成';
      meta.pages = manifest.total; meta.ok = manifest.ok; meta.cards = (manifest.cards || []).length;
      meta.students = (manifest.students || []).length;
      meta.warnings = (manifest.pages || []).filter((page) => page.ok !== true).length;
      meta.error = code === 0 ? null : log.trim().split('\n').slice(-6).join('\n');
    } else {
      meta.status = 'failed'; meta.stage = '失败'; meta.error = (log || `退出 ${code}`).slice(-2000);
    }
    meta.finishedAt = new Date().toISOString(); saveMeta(meta); jobs.delete(key);
  });
}

/** 扫描检测任务统一视图（id = key，便于 /jobs/:id 与 /judge/scans/<key> 对应）。 */
function normalizeScanJob(scan) {
  const status = normalizeJobStatus(scan.status);
  const percent = status === 'done' ? 100 : (status === 'failed' || status === 'cancelled') ? 100 : status === 'running' ? 50 : 0;
  return {
    ...scan,
    id: scan.key, type: 'scans',
    title: scan.filename || `答题卡扫描 ${scan.key}`,
    name: scan.filename || '',
    status,
    stage: scan.stage || '',
    progress: { percent, stage: scan.stage || '' },
    dir: path.join(scansRoot(), scan.key),
    updatedAt: scan.finishedAt || scan.startedAt || scan.uploadedAt || scan.createdAt || null
  };
}

function recoverStaleScan(key, meta) {
  if (!meta) return null;
  if ((meta.status === 'running' || meta.status === 'queued') && !activeScans.has(key)) {
    meta.status = 'failed'; meta.stage = '应用重启中断'; meta.error = '应用重启中断，请重新上传答题卡';
    meta.finishedAt = new Date().toISOString(); saveMeta(meta);
  }
  return meta;
}

function getScanJob(key) {
  const meta = recoverStaleScan(key, readMeta(key));
  return meta ? normalizeScanJob(summaryOf(key)) : null;
}

function listScanJobs() {
  let names = [];
  try { names = fs.readdirSync(scansRoot()).filter((name) => /^[a-f0-9]{12}$/.test(name)); } catch { /* 目录未建 */ }
  const out = [];
  for (const key of names) {
    const meta = recoverStaleScan(key, readMeta(key));
    if (!meta) continue;
    const scan = summaryOf(key);
    if (scan) out.push(normalizeScanJob(scan));
  }
  return out.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

function cancelScanJob(key) {
  const meta = readMeta(key);
  if (!meta) return null;
  if (!isUnfinishedJob(meta.status)) throw Object.assign(new Error('任务不在运行中'), { code: 'job-not-cancelable' });
  const child = activeScans.get(key);
  if (child) { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } activeScans.delete(key); }
  meta.status = 'cancelled'; meta.stage = '已取消'; meta.error = '任务已取消';
  meta.finishedAt = new Date().toISOString(); saveMeta(meta); jobs.delete(key);
  return normalizeScanJob(summaryOf(key));
}

function receivePdf(req, target) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const stream = fs.createWriteStream(target);
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD) { req.destroy(); stream.destroy(); reject(new Error('文件超过 200MB')); }
    });
    req.pipe(stream);
    stream.on('finish', () => resolve(size));
    stream.on('error', reject);
    req.on('error', reject);
  });
}

/* --------------------------------- 路由 --------------------------------- */

export function registerJudgeScan(ctx) {
  // 启动恢复：上次异常退出留下的 running 状态（本进程无活跃子进程）标记失败。
  for (const key of (() => { try { return fs.readdirSync(scansRoot()); } catch { return []; } })()) {
    if (/^[a-f0-9]{12}$/.test(key)) recoverStaleScan(key, readMeta(key));
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: PREFIX, method: 'GET',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = url.searchParams.get('keys');
      // 不带 keys（或 keys=all）→ 全量列表；保留旧调用 ?keys=a,b 的过滤语义
      if (raw === null || raw === 'all') {
        const scans = {};
        for (const scan of listScanJobs()) scans[scan.key] = scan;
        json(res, 200, { ok: true, scans });
        return;
      }
      const keys = raw.split(',').map((value) => value.trim()).filter((value) => /^[a-f0-9]{12}$/.test(value));
      const scans = {};
      for (const key of keys) { const item = getScanJob(key); if (item) scans[key] = item; }
      json(res, 200, { ok: true, scans });
    }
  }), 'judge scans list');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: PREFIX,
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rest = url.pathname.slice(PREFIX.length + 1).split('/').map((part) => decodeURIComponent(part)).filter((part) => part !== '');
      const key = rest[0] || '';

      if (key === 'runtime') {
        if (req.method === 'POST') { json(res, 202, { ok: true, runtime: startRuntime() }); return; }
        json(res, 200, { ok: true, runtime: runtimeView() }); return;
      }

      if (!/^[a-f0-9]{12}$/.test(key)) { json(res, 400, { ok: false, error: '批次标识不合法' }); return; }
      const dir = path.join(scansRoot(), key);

      if (rest.length === 2 && rest[1] === 'upload' && req.method === 'POST') {
        try {
          const rawIds = url.searchParams.get('ids') || '';
          const ids = rawIds.split(',').map((id) => id.trim()).filter((id) => safeId(id));
          if (ids.length === 0) { json(res, 400, { ok: false, error: '缺少题号' }); return; }
          if (keyOf(ids) !== key) { json(res, 400, { ok: false, error: '批次标识与题号不匹配' }); return; }
          if (!runtimeReady()) { json(res, 409, { ok: false, error: '扫描运行环境未安装', runtime: runtimeView() }); return; }
          const previous = readMeta(key);
          if (previous && isGraded(key)) { json(res, 409, { ok: false, error: '这批题已经判分，删掉判分数据后才能重新上传' }); return; }
          let filename = String(req.headers['x-filename'] ?? 'answer.pdf');
          try { filename = decodeURIComponent(filename); } catch { /* 没编码就原样用 */ }
          filename = filename.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(0, 80) || 'answer.pdf';
          const size = await receivePdf(req, path.join(dir, 'source.pdf'));
          if (size === 0) { json(res, 400, { ok: false, error: '文件是空的' }); return; }
          const meta = { key, ids, filename, size, status: 'running', stage: '开始检测', createdAt: previous?.createdAt ?? new Date().toISOString(), uploadedAt: new Date().toISOString() };
          saveMeta(meta); jobs.set(key, meta);
          startScan(key);
          json(res, 202, { ok: true, scan: summaryOf(key) });
        } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
        return;
      }

      if (rest.length === 2 && rest[1] === 'cancel' && req.method === 'POST') {
        try {
          const cancelled = cancelScanJob(key);
          if (!cancelled) { json(res, 404, { ok: false, error: '还没有上传答题卡' }); return; }
          json(res, 200, { ok: true, scan: summaryOf(key) }); return;
        } catch (error) { json(res, Number(error?.code === 'job-not-cancelable' ? 409 : 400), { ok: false, error: String(error?.message ?? error) }); return; }
      }

      if (rest.length === 1 && req.method === 'GET') {
        const scan = getScanJob(key);
        if (scan === null) { json(res, 404, { ok: false, error: '还没有上传答题卡' }); return; }
        json(res, 200, { ok: true, scan }); return;
      }

      if (rest.length === 2 && rest[1] === 'manifest' && req.method === 'GET') {
        const manifest = readManifest(key);
        if (manifest === null) { json(res, 404, { ok: false, error: '还没有 manifest' }); return; }
        json(res, 200, { ok: true, manifest }); return;
      }

      if (req.method === 'GET' && rest[1] === 'source.pdf') {
        const file = path.join(dir, 'source.pdf');
        if (!fs.existsSync(file)) { json(res, 404, { ok: false, error: '原文件不存在' }); return; }
        const stat = fs.statSync(file);
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': stat.size, 'content-disposition': `inline; filename="${encodeURIComponent(path.basename(file))}"`, 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res); return;
      }

      if (req.method === 'GET' && (rest[1] === 'pages' || rest[1] === 'cells') && rest[2]) {
        const base = path.join(dir, 'out', rest[1]);
        const target = path.resolve(base, rest[2]);
        if (!target.startsWith(base + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) { json(res, 404, { ok: false, error: '图片不存在' }); return; }
        const ext = path.extname(target).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'application/octet-stream';
        res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
        fs.createReadStream(target).pipe(res); return;
      }

      json(res, 404, { ok: false, error: '未知操作' });
    }
  }), 'judge scans item/upload/files');


  const adapter = {
    type: 'scans',
    hasPerJobDir: false,
    dirOf: (job) => path.join(scansRoot(), String(job?.key || job?.id || '')),
    list: () => listScanJobs(),
    get: (id) => {
      const key = String(id ?? '').replace(/^scan-/, '');
      if (!/^[a-f0-9]{12}$/.test(key)) return null;
      return getScanJob(key);
    },
    cancel: (id) => {
      const key = String(id ?? '').replace(/^scan-/, '');
      if (!/^[a-f0-9]{12}$/.test(key)) return null;
      return cancelScanJob(key);
    },
    capabilities(job) {
      const status = normalizeJobStatus(job?.status);
      return normalizeCapabilities({
        cancel: isUnfinishedJob(status),
        delete: false,
        reveal: true
      });
    }
  };
  return { PREFIX, adapter };
}
