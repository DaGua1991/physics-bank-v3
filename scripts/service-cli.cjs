#!/usr/bin/env node
'use strict';

/**
 * 物理题库 v3 · 跨平台服务管理入口（P0-01 修复）。
 *
 * 目的：package.json 的 npm scripts 不再直接依赖 bash。
 *   - macOS / Linux：透传给既有的 scripts/service.sh（保留沙箱 start_new_session 等特殊处理，行为零变化）。
 *   - Windows：用 Node 原生实现同名子命令（spawn / taskkill / netstat / http 探活），无需 bash、lsof、kill。
 *
 * 子命令：start | stop | restart | status | logs [n] | url | health
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const PORT = process.env.PB3_PORT || '8799';
const HOST = process.env.PB3_HOST || '127.0.0.1';
const STATE_DIR = path.resolve(process.env.PB3_STATE_DIR || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.physics-bank-v3'));
const PID_FILE = path.join(STATE_DIR, 'service.pid');
const LOG_FILE = path.join(STATE_DIR, 'service.log');
const RUNTIME = path.join(ROOT, 'runtime', 'server.cjs');
const URL = `http://${HOST}:${PORT}/physics-bank-v2/`;
const HEALTH = `http://${HOST}:${PORT}/healthz`;
const ARGS = process.argv.slice(2);
const CMD = ARGS[0] || 'status';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** macOS / Linux：完全交给既有脚本，避免行为漂移。 */
function delegateToShell() {
  const script = path.join(__dirname, 'service.sh');
  const result = spawnSync('bash', [script, ...ARGS], { stdio: 'inherit' });
  if (result.error) {
    console.error('无法启动 bash：' + result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

function httpOk(url, timeout = 2000) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.setTimeout(timeout, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function httpBody(url) {
  return new Promise((resolve) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body.trim()));
    }).on('error', () => resolve(''));
  });
}

function readPid() {
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

function alive(pid) {
  if (!pid) return false;
  if (IS_WIN) {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' });
    return r.status === 0 && String(r.stdout || '').includes(String(pid));
  }
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Windows 端口反查：netstat -ano 找 LISTENING 的 PID。 */
function portPid() {
  const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const m = line.match(/:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
    if (m && m[1] === PORT) return parseInt(m[2], 10);
  }
  return null;
}

function runningPid() {
  const byPort = portPid();
  const byFile = readPid();
  if (byPort && alive(byPort)) return byPort;
  if (byFile && alive(byFile)) return byFile;
  return null;
}

async function waitHealth(tries = 40, gap = 250) {
  for (let i = 0; i < tries; i++) {
    if (await httpOk(HEALTH)) return true;
    await sleep(gap);
  }
  return false;
}

async function cmdStart() {
  const existing = runningPid();
  if (existing) { console.log(`服务已在运行 (PID ${existing}): ${URL}`); return 0; }
  if (await httpOk(HEALTH)) {
    console.error(`端口 ${PORT} 已有服务响应，但未找到本服务的 PID 记录，请检查端口占用。`);
    return 1;
  }
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logFd = fs.openSync(LOG_FILE, 'a');
  const env = { ...process.env };
  env.PB3_STATE_DIR = STATE_DIR;
  env.DSH_HOME = path.join(STATE_DIR, 'dsh');
  env.NODE_OPTIONS = '';
  // 与 service.sh 一致：不注入 PHYSICS_BANK_ROOT，题库根由网页设置决定。
  const child = spawn(process.execPath, [RUNTIME, `--port=${PORT}`], {
    cwd: ROOT, env, stdio: ['ignore', logFd, logFd], detached: true, windowsHide: true
  });
  fs.writeFileSync(PID_FILE, String(child.pid));
  child.unref();
  fs.closeSync(logFd);
  if (await waitHealth()) {
    const real = portPid() || child.pid;
    fs.writeFileSync(PID_FILE, String(real));
    console.log(`服务已就绪 (PID ${real}): ${URL}`);
    return 0;
  }
  console.error('启动超时，最近日志：');
  try {
    console.error(fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).slice(-30).join('\n'));
  } catch { /* ignore */ }
  return 1;
}

async function cmdStop() {
  const pid = runningPid();
  if (!pid) {
    console.log('服务未运行。');
    try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
    return 0;
  }
  console.log(`停止服务 (PID ${pid})...`);
  if (IS_WIN) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
  }
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(250);
  if (alive(pid) && IS_WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  console.log('服务已停止。');
  return 0;
}

async function cmdStatus() {
  const pid = runningPid();
  const ok = await httpOk(HEALTH);
  console.log('物理题库 v3 · 本地网站服务');
  console.log(`  状态:   ${pid ? `运行中 (PID ${pid})` : '未运行'}`);
  console.log(`  健康:   ${ok ? '正常' : '不可达'}`);
  console.log(`  地址:   ${URL}`);
  console.log(`  状态目录: ${STATE_DIR}`);
  console.log(`  日志:   ${LOG_FILE}`);
  return ok ? 0 : 1;
}

function cmdLogs() {
  const n = parseInt(ARGS[1] || '50', 10) || 50;
  try {
    const lines = fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/);
    console.log(lines.slice(-n).join('\n'));
  } catch { console.log(`尚无日志文件: ${LOG_FILE}`); }
  return 0;
}

async function cmdHealth() {
  if (await httpOk(HEALTH)) {
    console.log(await httpBody(HEALTH));
    return 0;
  }
  console.error('健康检查失败：无法连接 ' + HEALTH);
  return 1;
}

async function main() {
  // 非 Windows 一律走既有脚本（保证现有功能与行为零变化）。
  if (!IS_WIN) return delegateToShell();

  switch (CMD) {
    case 'start': return cmdStart();
    case 'stop': return cmdStop();
    case 'restart': {
      const s = await cmdStop();
      return s === 0 ? cmdStart() : s;
    }
    case 'status': return cmdStatus();
    case 'logs': return cmdLogs();
    case 'url': console.log(URL); return 0;
    case 'health': return cmdHealth();
    default:
      console.error('用法: node scripts/service-cli.cjs {start|stop|restart|status|logs [n]|url|health}');
      return 2;
  }
}

main().then((code) => process.exit(code ?? 0)).catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exit(1);
});
