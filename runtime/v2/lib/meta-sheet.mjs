/**
 * 元数据 Excel 往返：导出 → 人工改 → 导入预览 → 应用。
 *
 * 只改 meta.yml（走 v1 /items/update），不碰 q.tex / 题图。
 * 导出支持：全部 / 当前筛选 / 已选。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '..', 'vendor', 'meta-sheet', 'meta_sheet.py');
const PREFIX = '/physics-bank-v2/meta-sheet';
const MAX_UPLOAD = 30 * 1024 * 1024;
const ALLOWED = new Set(['type', 'track', 'stage', 'kind', 'difficulty', 'source', 'review', 'reviewNote', 'answerSource', 'tags', 'knowledge', 'catalog']);

const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const indexFile = () => path.join(bankRoot(), 'index.json');
const knowledgeFiles = () => ({
  points: path.join(bankRoot(), '_knowledge', 'knowledge-points.json'),
  competition: path.join(bankRoot(), '_knowledge', 'knowledge-competition.json')
});
const pythonBin = () => platform.pythonBin();

const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const body = (req, limit = MAX_UPLOAD) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (chunk) => { size += chunk.length; if (size > limit) { reject(new Error('文件超过 30MB')); req.destroy(); return; } chunks.push(chunk); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

function tempDir() { const dir = path.join(os.tmpdir(), `pb-meta-sheet-${randomUUID().slice(0, 8)}`); fs.mkdirSync(dir, { recursive: true }); return dir; }

function runPython(args) {
  const result = spawnSync(pythonBin(), [SCRIPT, ...args], { encoding: 'utf8', timeout: 120000 });
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || `退出 ${result.status}`).slice(-1500));
  return result.stdout;
}

function indexItems() {
  const doc = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
  return Array.isArray(doc.items) ? doc.items : [];
}

async function fetchFiltered(req, query) {
  const host = String(req.headers.host || '');
  if (host === '') throw new Error('缺少 Host，无法读取筛选结果');
  const params = new URLSearchParams(query);
  params.delete('page'); params.delete('pageSize');
  params.set('pageSize', '100');
  const items = [];
  for (let page = 1; page <= 60; page += 1) {
    params.set('page', String(page));
    const response = await fetch(`http://${host}/physics-bank/items?${params.toString()}`);
    if (!response.ok) throw new Error(`读取筛选结果失败 HTTP ${response.status}`);
    const data = await response.json();
    const pageItems = Array.isArray(data.items) ? data.items : [];
    items.push(...pageItems);
    if (pageItems.length === 0 || items.length >= Number(data.total || 0) || page >= Number(data.pages || 1)) break;
  }
  return items;
}

function exportWorkbook(items, dir) {
  const out = path.join(dir, 'meta.xlsx');
  const itemsFile = path.join(dir, 'items.json');
  fs.writeFileSync(itemsFile, JSON.stringify(items));
  const files = knowledgeFiles();
  runPython(['export', '--index', indexFile(), '--items', itemsFile, '--points', files.points, '--competition', files.competition, '--out', out]);
  if (!fs.existsSync(out)) throw new Error('Excel 生成失败');
  return out;
}

function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function registerMetaSheet(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/export`, method: 'GET',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const mode = url.searchParams.get('mode') || 'all';
      let dir = null;
      try {
        let items;
        if (mode === 'ids') {
          const ids = new Set((url.searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter(Boolean));
          items = indexItems().filter((item) => ids.has(item.id));
        } else if (mode === 'filtered') {
          const query = new URLSearchParams(url.searchParams);
          query.delete('mode');
          items = await fetchFiltered(req, query.toString());
        } else {
          items = indexItems();
        }
        if (items.length === 0) { json(res, 400, { ok: false, error: '没有可导出的题目' }); return; }
        dir = tempDir();
        const file = exportWorkbook(items, dir);
        const name = `题库元数据-${stamp()}.xlsx`;
        const stat = fs.statSync(file);
        res.writeHead(200, {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="meta-sheet.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
          'content-length': stat.size,
          'cache-control': 'no-store'
        });
        fs.createReadStream(file).pipe(res).on('close', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
      } catch (error) {
        if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
        if (!res.headersSent) json(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    }
  }), 'meta sheet export');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/preview`, method: 'POST',
    handler: async (req, res) => {
      let dir = null;
      try {
        const buffer = await body(req);
        if (buffer.length === 0) { json(res, 400, { ok: false, error: '空文件' }); return; }
        dir = tempDir();
        const xlsx = path.join(dir, 'upload.xlsx');
        fs.writeFileSync(xlsx, buffer);
        const out = path.join(dir, 'result.json');
        const files = knowledgeFiles();
        runPython(['parse', '--xlsx', xlsx, '--index', indexFile(), '--points', files.points, '--competition', files.competition, '--out', out]);
        const result = JSON.parse(fs.readFileSync(out, 'utf8'));
        json(res, 200, { ok: true, ...result });
      } catch (error) {
        json(res, 400, { ok: false, error: String(error?.message ?? error) });
      } finally {
        if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
      }
    }
  }), 'meta sheet preview');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/apply`, method: 'POST',
    handler: async (req, res) => {
      try {
        const data = JSON.parse((await body(req, 10 * 1024 * 1024)).toString('utf8') || '{}');
        const rows = Array.isArray(data.rows) ? data.rows : [];
        if (rows.length === 0) { json(res, 400, { ok: false, error: '没有要应用的行' }); return; }
        if (rows.length > 200) { json(res, 400, { ok: false, error: '单次最多 200 行，请分批' }); return; }
        const known = new Set(indexItems().map((item) => item.id));
        const backupDir = path.join(bankRoot(), 'backups', `meta-sheet-${stamp()}`);
        const host = String(req.headers.host || '');
        const groups = new Map();
        for (const row of rows) {
          const id = String(row?.id || '');
          if (!known.has(id)) { json(res, 400, { ok: false, error: `题号不存在：${id}` }); return; }
          const patch = row?.patch || {};
          const keys = Object.keys(patch);
          if (keys.length === 0 || keys.some((key) => !ALLOWED.has(key))) { json(res, 400, { ok: false, error: `补丁字段不合法：${id}` }); return; }
          const signature = JSON.stringify(patch);
          if (!groups.has(signature)) groups.set(signature, { patch, ids: [] });
          groups.get(signature).ids.push(id);
        }
        for (const group of groups.values()) {
          for (const id of group.ids) {
            try {
              fs.mkdirSync(path.join(backupDir, id), { recursive: true });
              fs.copyFileSync(path.join(bankRoot(), 'bank', id, 'meta.yml'), path.join(backupDir, id, 'meta.yml'));
            } catch { /* 没有 meta 就跳过备份 */ }
          }
        }
        fs.writeFileSync(path.join(backupDir, 'changes.json'), JSON.stringify(rows, null, 2));
        const updated = [];
        const failed = [];
        for (const group of groups.values()) {
          for (let index = 0; index < group.ids.length; index += 100) {
            const chunk = group.ids.slice(index, index + 100);
            const response = await fetch(`http://${host}/physics-bank/items/update`, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: chunk, patch: group.patch })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.ok !== true) { failed.push(...chunk); continue; }
            updated.push(...(Array.isArray(result.updated) ? result.updated : chunk));
            if (Array.isArray(result.failed)) failed.push(...result.failed.map((entry) => entry.id ?? entry));
          }
        }
        json(res, 200, { ok: failed.length === 0, updated, failed, backup: backupDir });
      } catch (error) {
        json(res, 400, { ok: false, error: String(error?.message ?? error) });
      }
    }
  }), 'meta sheet apply');
}
