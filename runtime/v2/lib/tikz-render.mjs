/**
 * TikZ → PNG（题卡里的 TikZ 图，不再显示「[TikZ绘图]」占位）。
 *
 * 复用 dsh-tikz-editor 的编译层（vendor/tikz-compiler）：latex/xelatex + standalone，
 * 按内容自动选引擎；这里只多做一步 PDF → PNG（Ghostscript），并按源码哈希落盘缓存。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { TikzCompiler } = require(path.resolve(HERE, '..', 'vendor', 'tikz-compiler', 'compile.cjs'));
const PREFIX = '/physics-bank-v2/tikz';
const DPI = 192;
const VERSION = 'tikz-png-v3';
const EXTRA_PREAMBLE = [
  '\\usepackage{amsmath,amssymb}',
  '\\providecommand{\\degree}{\\ensuremath{{}^{\\circ}}}',
  '\\providecommand{\\celsius}{\\ensuremath{{}^{\\circ}}\\mathrm{C}}'
].join('\n');

const compiler = new TikzCompiler({ timeoutMs: 30000, cacheSize: 64, log: () => {} });
const inflight = new Map();

const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const cacheDir = () => path.join(bankRoot(), '工具箱', 'tikz-cache');
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };

function gsBin() {
  const candidates = [process.env.GS, process.env.GS_BIN, '/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/usr/bin/gs', 'gswin64c.exe', 'gswin32c.exe'];
  const found = candidates.find((file) => file && ((file.includes('/') || file.includes('\\')) ? fs.existsSync(file) : false));
  if (found) return found;
  const name = process.platform === 'win32' ? 'gswin64c.exe' : 'gs';
  try { if (spawnSync(name, ['--version'], { stdio: 'ignore' }).status === 0) return name; } catch { /* 没装 */ }
  return name;
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.readUInt32BE(12) !== 0x49484452) return { width: 0, height: 0 };
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function normalizeSource(code) {
  return String(code)
    .replace(/\\second\b/g, '\\mathrm{s}')
    .replace(/\\meter\b/g, '\\mathrm{m}')
    .replace(/\\radian\b/g, '\\mathrm{rad}')
    .replace(/\\per\b/g, '/')
    .replace(/\\centi\b/g, '\\mathrm{c}')
    .replace(/\\mili\b/g, '\\mathrm{m}')
    .replace(/\\kilo\b/g, '\\mathrm{k}')
    .replace(/\\Hertz\b/g, '\\mathrm{Hz}')
    .replace(/\\Watt\b/g, '\\mathrm{W}')
    .replace(/\\Joule\b/g, '\\mathrm{J}')
    .replace(/\\eV\b/g, '\\mathrm{eV}')
    .replace(/\\power\b/g, '^{2}')
    .replace(/\\oC\b/g, '{}^{\\circ}\\mathrm{C}')
    .replace(/\\K\b/g, '\\mathrm{K}')
    .replace(/\\mol\b/g, '\\mathrm{mol}')
    .replace(/\\mmHg\b/g, '\\mathrm{mmHg}')
    .replace(/\\dw\s*\{([^{}]*)\}/g, '\\,\\mathrm{$1}');
}

function keyOf(code) { return crypto.createHash('sha1').update(`${VERSION}\n${code}`).digest('hex').slice(0, 20); }

function readCached(key) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(cacheDir(), `${key}.json`), 'utf8'));
    if (fs.existsSync(path.join(cacheDir(), `${key}.png`)) && meta.width > 0) return meta;
  } catch { /* 未缓存 */ }
  return null;
}

async function render(code) {
  const key = keyOf(code);
  const cached = readCached(key);
  if (cached) return { ...cached, cached: true };
  if (inflight.has(key)) return inflight.get(key);
  const task = (async () => {
    const pdfResult = await compiler.exportPdf(normalizeSource(code), { preamble: EXTRA_PREAMBLE, autoCJK: true });
    if (pdfResult.ok !== true || !pdfResult.pdf) {
      const detail = (pdfResult.errors || [])[0]?.raw || pdfResult.message || 'TikZ 编译失败';
      throw new Error(String(detail).split('\n').slice(0, 3).join(' ').slice(0, 300));
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-tikz-'));
    try {
      const pdf = path.join(dir, 'figure.pdf');
      const png = path.join(dir, 'figure.png');
      fs.writeFileSync(pdf, pdfResult.pdf);
      const gs = spawnSync(gsBin(), ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pngalpha', `-r${DPI}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${png}`, pdf], { encoding: 'utf8', timeout: 60000 });
      if (gs.status !== 0 || !fs.existsSync(png)) throw new Error(`PNG 转换失败：${String(gs.stderr || '').slice(-300)}`);
      const buffer = fs.readFileSync(png);
      const size = pngSize(buffer);
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(path.join(cacheDir(), `${key}.png`), buffer);
      const meta = { key, width: size.width, height: size.height, bytes: buffer.length, engine: pdfResult.engine || '', ms: Date.now(), cached: false };
      fs.writeFileSync(path.join(cacheDir(), `${key}.json`), JSON.stringify(meta));
      return meta;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

export function registerTikz(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: `${PREFIX}/render`, method: 'POST',
    handler: async (req, res) => {
      try {
        const chunks = []; let size = 0;
        await new Promise((resolve, reject) => {
          req.on('data', (chunk) => { size += chunk.length; if (size > 200 * 1024) { reject(new Error('代码过长')); req.destroy(); return; } chunks.push(chunk); });
          req.on('end', resolve); req.on('error', reject);
        });
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (code === '') { json(res, 400, { ok: false, error: '缺少 code' }); return; }
        const meta = await render(code);
        // 192dpi 的像素 ÷2 ≈ 96dpi 的 CSS 尺寸，和正文视觉尺寸一致。
        json(res, 200, { ok: true, hash: meta.key, url: `${PREFIX}/${meta.key}`, width: meta.width, height: meta.height, cssWidth: Math.round(meta.width / 2), cssHeight: Math.round(meta.height / 2), cached: meta.cached === true });
      } catch (error) {
        json(res, 400, { ok: false, error: String(error?.message ?? error) });
      }
    }
  }), 'tikz render');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: PREFIX,
    handler: async (req, res) => {
      const name = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(PREFIX.length + 1));
      const match = /^([a-f0-9]{20})$/.exec(name);
      if (!match) { json(res, 404, { ok: false, error: 'not found' }); return; }
      const file = path.join(cacheDir(), `${match[1]}.png`);
      if (!fs.existsSync(file)) { json(res, 404, { ok: false, error: 'not found' }); return; }
      const stat = fs.statSync(file);
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': stat.size, 'cache-control': 'public, max-age=31536000, immutable' });
      fs.createReadStream(file).pipe(res);
    }
  }), 'tikz image');
}
