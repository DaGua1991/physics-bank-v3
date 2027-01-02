#!/usr/bin/env node
/**
 * 窗口冒烟（M6 · T11）：只读为主；排练（T7）与上线窗口共用。
 * 用法：
 *   node scripts/v4/window-smoke.mjs --base http://127.0.0.1:8799 [--expect-count N]
 *        [--state-dir <dir> --new-admin-password <pw>]   # 首启：读初始口令 → 强制改密 → 取证
 *        [--admin-password <pw>]                          # 已有管理员：直接登录取证
 * 退出码：0 全部通过；1 有失败项。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const args = process.argv.slice(2);
const argOf = (name, dflt = '') => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const base = argOf('base', 'http://127.0.0.1:18799').replace(/\/+$/, '');
const expectCount = argOf('expect-count', '');
const stateDir = argOf('state-dir', '');
const newAdminPassword = argOf('new-admin-password', '');
const adminPassword = argOf('admin-password', '');
const parsed = new URL(base);
const host = parsed.hostname;
const port = Number(parsed.port || 80);

function req(method, pathname, { cookie, csrf, body } = {}) {
    return new Promise((resolve) => {
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
        const headers = {};
        if (payload) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = String(payload.length);
        }
        if (cookie) headers.cookie = cookie;
        if (csrf) headers['x-csrf-token'] = csrf;
        const r = http.request({ host, port, path: pathname, method, headers, timeout: 20000 }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = text ? JSON.parse(text) : null; } catch { json = null; }
                const setCookie = res.headers['set-cookie'];
                const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie || '';
                const sid = /pb4_sid=([^;]*)/.exec(cookieHeader);
                resolve({
                    status: res.statusCode,
                    text,
                    json,
                    sidCookie: sid && sid[1] ? `pb4_sid=${sid[1]}` : null
                });
            });
        });
        r.on('timeout', () => { r.destroy(); resolve({ status: 0, text: 'timeout', json: null, sidCookie: null }); });
        r.on('error', (e) => resolve({ status: 0, text: String(e?.message ?? e), json: null, sidCookie: null }));
        if (payload) r.write(payload);
        r.end();
    });
}

const checks = [];
function check(name, ok, detail = '') {
    checks.push({ name, ok: Boolean(ok), detail });
}

async function login(username, password) {
    const res = await req('POST', '/physics-bank-v4/auth/login', { body: { username, password } });
    if (res.status !== 200 || !res.json?.ok) return { error: `login ${res.status}` };
    return {
        cookie: res.sidCookie,
        csrf: res.json.data?.csrfToken || '',
        mustChangePassword: Boolean(res.json.data?.mustChangePassword)
    };
}

async function main() {
    // —— 匿名只读探测 ——
    const hz = await req('GET', '/healthz');
    check('GET /healthz 200', hz.status === 200, `status=${hz.status}`);

    const h4 = await req('GET', '/physics-bank-v4/health');
    check('GET /physics-bank-v4/health 200 且 ok', h4.status === 200 && h4.json?.ok === true, `status=${h4.status} ${h4.text.slice(0, 80)}`);

    const shell = await req('GET', '/physics-bank-v2/');
    check('静态壳 GET /physics-bank-v2/ 200', shell.status === 200 && shell.text.length > 100, `status=${shell.status}`);

    const anonItems = await req('GET', '/physics-bank/items?page=1&pageSize=1');
    check('未登录 GET /physics-bank/items → 401', anonItems.status === 401, `status=${anonItems.status}`);

    // —— 可选：管理员初始化 / 登录 ——
    let session = null;
    if (stateDir) {
        const initFile = path.join(stateDir, 'accounts', 'initial-admin-password.txt');
        if (fs.existsSync(initFile)) {
            const initial = fs.readFileSync(initFile, 'utf8').trim();
            const first = await login('admin', initial);
            if (first.error) {
                check('管理员初始口令登录', false, first.error);
            } else if (first.mustChangePassword) {
                if (!newAdminPassword) {
                    check('管理员初始口令登录（待首次改密）', true, '未提供 --new-admin-password，跳过初始化改密');
                    session = null;
                } else {
                    const changed = await req('POST', '/physics-bank-v4/auth/change-password', {
                        cookie: first.cookie,
                        csrf: first.csrf,
                        body: { oldPassword: initial, newPassword: newAdminPassword }
                    });
                    check('首次登录改密 200', changed.status === 200, `status=${changed.status} ${changed.text.slice(0, 60)}`);
                    const again = await login('admin', newAdminPassword);
                    check('新口令登录 200', !again.error, again.error || '');
                    session = again.error ? null : again;
                }
            } else {
                session = first;
            }
        }
    }
    if (!session && adminPassword) {
        const s = await login('admin', adminPassword);
        check('管理员口令登录 200', !s.error, s.error || '');
        session = s.error ? null : s;
    }

    // —— 带登录取证（只读）——
    if (session) {
        const items = await req('GET', '/physics-bank/items?page=1&pageSize=20', { cookie: session.cookie });
        const list = items.json?.items ?? [];
        check('题库列表 200 且有题', items.status === 200 && list.length > 0, `status=${items.status} items=${list.length} total=${items.json?.total}`);
        if (expectCount !== '') {
            check(`题库总数 = ${expectCount}`, Number(items.json?.total) === Number(expectCount), `total=${items.json?.total}`);
        }

        const ids = list.slice(0, 3).map((item) => item.id);
        const texts = await req('POST', '/physics-bank/item-texts', { cookie: session.cookie, csrf: session.csrf, body: { ids } });
        const textsMap = texts.json?.texts ?? texts.json?.data?.texts ?? {};
        const got = ids.every((id) => typeof textsMap[id] === 'string' && textsMap[id].length > 0);
        check('item-texts 抽 3 题文本非空', texts.status === 200 && got, `status=${texts.status} ids=${ids.join(',')}`);

        const papers = await req('GET', '/physics-bank-v2/papers', { cookie: session.cookie });
        check('精品卷树 200', papers.status === 200 && papers.json !== null, `status=${papers.status}`);

        const overview = await req('GET', '/physics-bank-v4/admin/overview', { cookie: session.cookie });
        const ov = overview.json?.data ?? {};
        check('admin/overview 200', overview.status === 200 && typeof ov.questions === 'object', `status=${overview.status}`);
        if (expectCount !== '') {
            check('overview.questions.count = 期望题数', Number(ov.questions?.count) === Number(expectCount), `count=${ov.questions?.count}`);
        }

        const audit = await req('GET', '/physics-bank-v4/admin/audit?pageSize=5', { cookie: session.cookie });
        check('admin/audit 200 且 items 为数组', audit.status === 200 && Array.isArray(audit.json?.data?.items), `status=${audit.status} total=${audit.json?.data?.total}`);
    }

    const failed = checks.filter((c) => !c.ok);
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' — ' + c.detail : ''}`);
    console.log(`SUMMARY pass=${checks.length - failed.length} fail=${failed.length} base=${base}`);
    process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
    console.error('window-smoke 异常：', String(error?.stack ?? error));
    process.exit(1);
});
