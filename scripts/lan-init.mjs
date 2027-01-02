#!/usr/bin/env node
/**
 * 物理题库 v3 · 局域网/外网登录配置工具。
 *
 * 用法：
 *   node scripts/lan-init.mjs --user DaGua --password '<密码>' [--port=5178] [--public]
 *   node scripts/lan-init.mjs --status
 *   node scripts/lan-init.mjs --migrate-v2         从 v2 的 lan.json 迁移用户名/密码哈希
 *   node scripts/lan-init.mjs --set-public on|off   开关公网模式（花生壳）
 *   node scripts/lan-init.mjs --rotate-secret
 *
 * 配置文件：<状态目录>/lan.json（默认 ~/.physics-bank-v3/lan.json，可用 LAN_CONFIG 覆盖）
 * 密码以 scrypt 哈希保存，不落明文；文件权限 0600。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { hashPassword } = require('../runtime/lan-auth.cjs');

const stateDir = process.env.PB3_STATE_DIR
  ? path.resolve(process.env.PB3_STATE_DIR)
  : path.join((process.env.HOME || process.env.USERPROFILE || ''), '.physics-bank-v3');
const file = process.env.LAN_CONFIG || path.join(stateDir, 'lan.json');
const args = process.argv.slice(2);
const value = (name) => {
  const arg = args.find((entry) => entry.startsWith(`--${name}=`));
  if (arg) return arg.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const has = (name) => args.includes(`--${name}`);

function load(target = file) {
  try { return JSON.parse(fs.readFileSync(target, 'utf8')); } catch { return {}; }
}
function save(doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

if (has('status')) {
  const doc = load();
  if (!fs.existsSync(file)) { console.log('尚未配置。'); process.exit(0); }
  console.log(`配置：${file}`);
  console.log(`  用户：${doc.username}`);
  console.log(`  端口：${doc.port || 5178}`);
  console.log(`  公网模式：${doc.publicMode ? '开启（花生壳/反代场景，强制登录）' : '关闭（仅局域网直连）'}`);
  console.log(`  会话时长：${doc.sessionTtlHours || 720} 小时`);
  console.log(`  密钥：${doc.secret ? '已设置' : '缺失'}`);
  process.exit(0);
}

if (has('migrate-v2')) {
  const legacy = path.join((process.env.HOME || process.env.USERPROFILE || ''), '.physics-bank-v2', 'lan.json');
  if (!fs.existsSync(legacy)) { console.error(`找不到 v2 配置：${legacy}`); process.exit(1); }
  const old = load(legacy);
  if (!old.username || !old.passwordHash || !old.secret) { console.error('v2 配置不完整'); process.exit(1); }
  const next = { ...load(), ...old, port: old.port || 5178, migratedFrom: legacy, updatedAt: new Date().toISOString() };
  // 迁移沿用原密码哈希与签名密钥，登录凭据不变；公网模式默认关闭，需显式开启。
  if (next.publicMode === undefined) next.publicMode = false;
  save(next);
  console.log(`已从 v2 迁移：${file}`);
  console.log('  用户名与密码保持不变；公网模式默认关闭，确认后执行 --set-public on');
  process.exit(0);
}

// --public 是早期文档写法，等价于 --set-public on；保留兼容，避免静默无效。
const setPublic = value('set-public') ?? (has('public') ? 'on' : undefined);
if (setPublic !== undefined) {
  if (!['on', 'off'].includes(setPublic)) { console.error('--set-public 只接受 on 或 off'); process.exit(1); }
  const doc = load();
  if (!doc.username || !doc.passwordHash || !doc.secret) { console.error('请先创建配置'); process.exit(1); }
  doc.publicMode = setPublic === 'on';
  doc.updatedAt = new Date().toISOString();
  save(doc);
  console.log(`公网模式已${doc.publicMode ? '开启' : '关闭'}：${file}`);
  process.exit(0);
}

let current = load();
const username = value('user') ?? current.username;
const password = value('password');
const port = Number(value('port') ?? current.port ?? 5178);
const rotate = has('rotate-secret');

if (!username) { console.error('缺少 --user=<用户名>'); process.exit(1); }
let passwordHash = current.passwordHash;
if (password !== undefined) passwordHash = hashPassword(password);
if (!passwordHash) { console.error('第一次创建需要 --password=<密码>'); process.exit(1); }
if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('端口不合法'); process.exit(1); }

const secret = rotate || !current.secret ? crypto.randomBytes(48).toString('hex') : current.secret;
const doc = {
  host: '0.0.0.0',
  port,
  username,
  passwordHash,
  secret,
  publicMode: current.publicMode === true,
  sessionTtlHours: Number(current.sessionTtlHours || 720),
  updatedAt: new Date().toISOString()
};
save(doc);
console.log(`配置已写入：${file}`);
console.log(`  用户：${username}`);
console.log(`  端口：${port}`);
console.log(`  密码：${password !== undefined ? '已更新（哈希保存）' : '沿用原密码'}`);
console.log(`  公网模式：${doc.publicMode ? '开启' : '关闭'}`);
