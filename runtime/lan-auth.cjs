'use strict';

/**
 * 局域网 / 外网访问的登录层：登录页 + 签名 Cookie。
 *
 * 只用在 LAN 宿主（lan-server.cjs）；本机 127.0.0.1 的主服务不启用。
 * 密码以 scrypt 哈希存在 ~/.physics-bank-v3/lan.json，不落明文。
 *
 * ⚠️ publicMode：花生壳 / 反向代理把请求转发到 127.0.0.1 时，remoteAddress
 *    看起来是本机地址。此时绝不能按"本机免登录"放行，否则外网完全裸奔。
 */

const crypto = require('node:crypto');
const os = require('node:os');

const COOKIE = 'pb_lan';
const LOGIN_PATH = '/login';
const LOGOUT_PATH = '/logout';

const LOGIN_PAGE = (next, error, username) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>物理题库 · 登录</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    background: radial-gradient(1200px 600px at 20% 0%, #E8F1EC 0%, #F7FAF8 45%, #FFFFFF 100%); color:#1F2937; }
  .card { width:100%; max-width:360px; background:rgba(255,255,255,.86); border:1px solid rgba(31,41,55,.08);
    border-radius:18px; padding:28px 26px 24px; box-shadow:0 18px 50px rgba(23,54,40,.10); backdrop-filter: blur(16px); }
  .brand { display:flex; align-items:center; gap:10px; margin-bottom:22px; }
  .logo { width:36px; height:36px; border-radius:11px; background:#123D2E; color:#D7F0DF; display:grid; place-items:center; font-weight:700; }
  .brand b { display:block; font-size:15px; letter-spacing:.02em; }
  .brand span { display:block; font-size:10px; letter-spacing:.18em; color:#6B7280; }
  h1 { font-size:19px; margin:0 0 4px; font-weight:600; }
  p.hint { margin:0 0 18px; color:#6B7280; font-size:12px; }
  label { display:block; font-size:12px; color:#4B5563; margin:12px 0 6px; }
  input { width:100%; height:42px; padding:0 12px; border:1px solid #D7DEE5; border-radius:10px; font-size:16px; background:#fff; }
  input:focus { outline:none; border-color:#2F6B4F; box-shadow:0 0 0 3px rgba(47,107,79,.14); }
  button { width:100%; height:44px; margin-top:20px; border:0; border-radius:11px; background:#123D2E; color:#fff; font-size:15px; font-weight:600; }
  button:active { transform: translateY(1px); }
  .error { margin-top:14px; padding:9px 11px; border-radius:9px; background:#FDECEC; color:#8A2222; font-size:12px; }
  .foot { margin-top:18px; color:#9CA3AF; font-size:10px; text-align:center; }
</style></head>
<body><main class="card">
  <div class="brand"><div class="logo">物</div><div><b>物理题库</b><span>PHYSICS BANK</span></div></div>
  <h1>登录</h1><p class="hint">访问题库需要验证身份</p>
  <form method="post" action="${LOGIN_PATH}">
    <input type="hidden" name="next" value="${escapeAttr(next)}">
    <label>用户名</label>
    <input name="username" autocomplete="username" value="${escapeAttr(username)}" autocapitalize="off" autocorrect="off" required>
    <label>密码</label>
    <input name="password" type="password" autocomplete="current-password" required>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <button type="submit">进入题库</button>
  </form>
  <div class="foot">仅限同一局域网 · 登录状态保持 30 天</div>
</main></body></html>`;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function escapeAttr(text) { return escapeHtml(text); }

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expected = Buffer.from(parts[2], 'hex');
  let actual;
  try { actual = crypto.scryptSync(String(password), salt, expected.length); } catch { return false; }
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function wantsHtml(req) {
  return String(req.headers.accept || '').includes('text/html');
}

function createLanAuth(options) {
  const username = String(options.username || '');
  const passwordHash = String(options.passwordHash || '');
  const secret = String(options.secret || '');
  // 公网入口（花生壳）即使是回环来源也必须验票；局域网直连才允许本机免登录。
  const publicMode = options.publicMode === true;
  const sessionTtlMs = Number(options.sessionTtlHours || 720) * 3600 * 1000;
  if (username === '' || passwordHash === '' || secret.length < 32) throw new Error('LAN 认证配置不完整');
  const fingerprint = crypto.createHash('sha256').update(passwordHash).digest('hex').slice(0, 12);
  const attempts = new Map();
  const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list || []) if (entry.family === 'IPv4') localAddresses.add(entry.address);
  }

  function sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  function verifyToken(token) {
    const [body, mac] = String(token || '').split('.');
    if (!body || !mac) return null;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const left = Buffer.from(mac);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (payload.u !== username || payload.pw !== fingerprint) return null;
    if (!Number.isFinite(payload.exp) || payload.exp < Date.now()) return null;
    return payload;
  }

  function current(req) { return verifyToken(parseCookies(req.headers.cookie)[COOKIE]); }

  function setCookie(res, token) {
    const maxAge = Math.floor(sessionTtlMs / 1000);
    res.setHeader('set-cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
  }

  function clearCookie(res) {
    res.setHeader('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }

  function redirect(res, location) {
    res.writeHead(302, { location, 'cache-control': 'no-store' });
    res.end();
  }

  function page(res, status, next, error = '', user = '') {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(LOGIN_PAGE(next, error, user));
  }

  function safeNext(value) {
    const next = String(value || '');
    return next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/physics-bank-v2/';
  }

  function rateLimited(ip) {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || entry.reset < now) { attempts.set(ip, { count: 1, reset: now + 10 * 60 * 1000 }); return false; }
    entry.count += 1;
    return entry.count > 8;
  }

  /** 处理登录/登出；返回 true 表示已经写完响应。 */
  async function handle(req, res, url) {
    if (url.pathname === LOGIN_PATH) {
      const next = safeNext(url.searchParams.get('next'));
      if (req.method === 'GET') {
        if (current(req)) { redirect(res, next); return true; }
        page(res, 200, next);
        return true;
      }
      if (req.method === 'POST') {
        let form;
        try { form = new URLSearchParams(await readBody(req)); } catch { page(res, 413, next, '提交内容过大'); return true; }
        const inputUser = String(form.get('username') || '');
        const inputPass = String(form.get('password') || '');
        const target = safeNext(form.get('next') || next);
        const ip = req.socket?.remoteAddress || '';
        if (rateLimited(ip)) { page(res, 429, target, '尝试次数过多，请 10 分钟后再试', inputUser); return true; }
        if (inputUser === username && verifyPassword(inputPass, passwordHash)) {
          attempts.delete(ip);
          setCookie(res, sign({ u: username, exp: Date.now() + sessionTtlMs, pw: fingerprint }));
          redirect(res, target);
          return true;
        }
        page(res, 401, target, '用户名或密码不对', inputUser);
        return true;
      }
      res.writeHead(405, { allow: 'GET, POST' }); res.end();
      return true;
    }
    if (url.pathname === LOGOUT_PATH) {
      clearCookie(res);
      redirect(res, LOGIN_PATH);
      return true;
    }
    return false;
  }

  function allow(req) {
    if (req.method === 'GET' && (req.url || '').startsWith('/healthz')) return true;
    if (req.url === '/favicon.ico') return true;
    // ⚠️ 公网模式下不走"本机免登录"：花生壳把外网请求转发到 127.0.0.1，
    //    按地址放行等于把题库和所有管理接口直接暴露给公网。
    if (!publicMode) {
      const address = req.socket?.remoteAddress || '';
      if (localAddresses.has(address)) {
        req.lanAuthorized = true;
        req.lanLocal = true;
        return true;
      }
    }
    const payload = current(req);
    if (!payload) return false;
    req.lanAuthorized = true;
    req.lanUser = payload.u;
    return true;
  }

  function deny(req, res, url) {
    if (wantsHtml(req)) {
      const next = `${url.pathname}${url.search || ''}`;
      redirect(res, `${LOGIN_PATH}?next=${encodeURIComponent(next)}`);
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'www-authenticate': 'Cookie' });
    res.end(JSON.stringify({ ok: false, code: 'unauthorized', message: '请先登录' }));
  }

  return { handle, allow, deny, hashPassword, verifyPassword, publicMode };
}

module.exports = { createLanAuth, hashPassword, verifyPassword, COOKIE, LOGIN_PATH, LOGOUT_PATH };
