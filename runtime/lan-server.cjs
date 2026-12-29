#!/usr/bin/env node
'use strict';

/**
 * 局域网 / 花生壳外网宿主：和主服务同一套路由，多三件事：
 *   - 绑 0.0.0.0，iPad/Safari/花生壳能访问
 *   - 登录页 + 签名 Cookie（凭据在 ~/.physics-bank-v3/lan.json，scrypt 哈希）
 *   - publicMode=true 时强制验票、阻断本机专属接口、修正反代 Host
 *
 * 用法：node lan-server.cjs [--port=5178] [--host=0.0.0.0]
 * 配置：~/.physics-bank-v3/lan.json（可用 LAN_CONFIG 覆盖路径）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./server.cjs');
const configStore = require('./config-store.cjs');

const CONFIG_FILE = process.env.LAN_CONFIG || path.join(configStore.stateDir(), 'lan.json');

function readConfig() {
  try {
    const doc = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (!doc.username || !doc.passwordHash || !doc.secret) throw new Error('缺少 username/passwordHash/secret');
    return doc;
  } catch (error) {
    console.error(`读取 LAN 配置失败：${CONFIG_FILE}\n${error?.message ?? error}`);
    console.error('先运行：node scripts/lan-init.mjs --user DaGua --password <密码>');
    process.exit(1);
  }
}

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const entry of list || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      out.push({ name, address: entry.address });
    }
  }
  const preferred = out.find((entry) => entry.name === 'en0') || out[0];
  return out.sort((left, right) => {
    if (left === preferred) return -1;
    if (right === preferred) return 1;
    return left.name.localeCompare(right.name);
  });
}

function printUrls(port, publicMode) {
  console.log(`物理题库${publicMode ? '外网入口' : '局域网'}服务：`);
  if (publicMode) console.log(`  ⚠️ 公网模式：强制登录，模型/设置/入库等本机接口已阻断`);
  const hostname = os.hostname().replace(/\.local$/i, '');
  console.log(`  本机      http://127.0.0.1:${port}/`);
  console.log(`  主机名    http://${hostname}.local:${port}/`);
  for (const entry of lanAddresses()) console.log(`  局域网    http://${entry.address}:${port}/  (${entry.name})`);
}

const argPort = process.argv.find((value) => value.startsWith('--port='));
const argHost = process.argv.find((value) => value.startsWith('--host='));
const config = readConfig();
const port = argPort ? Number(argPort.slice(7)) : Number(config.port || 5178);
const host = argHost ? argHost.slice(7) : String(config.host || '0.0.0.0');

startServer({
  host,
  port,
  auth: {
    username: config.username,
    passwordHash: config.passwordHash,
    secret: config.secret,
    sessionTtlHours: config.sessionTtlHours || 720,
    // 花生壳/反代入口必须开启：转发后 remoteAddress 是 127.0.0.1，
    // 不强制验票会导致公网任何人都能直接进题库。
    publicMode: config.publicMode === true
  },
  log: (message) => console.log(`[${new Date().toISOString()}] ${message}`)
}).then((instance) => {
  printUrls(instance.port, config.publicMode === true);
  const shutdown = () => { instance.close().then(() => process.exit(0)).catch(() => process.exit(0)); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
