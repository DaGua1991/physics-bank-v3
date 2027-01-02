#!/usr/bin/env node
/**
 * M6 · T8 轻量接口复测（5 万题夹具 · 临时服务）。
 * 用法：
 *   node scripts/v4/bench-api.mjs [--data DIR] [--port 18798] [--out FILE]
 * 覆盖：login(scrypt) / admin/overview / admin/audit（60 条后查询）/ publish 写入 /
 *       student my-papers / 学生 item-texts 剥宏 / admin/reindex reconcile。
 * 说明：只运行在临时 state 目录与合成夹具上；不触碰生产与真实题库。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DATA = path.resolve(arg('data', path.join(os.tmpdir(), 'v4-fixture')));
const PORT = Number(arg('port', '18798'));
const OUT = arg('out', '');
const BASE = `http://127.0.0.1:${PORT}`;
const STATE_DIR = path.join(os.tmpdir(), `v4-bench-api-state-${process.pid}`);

const ADMIN_INITIAL = 'BenchAdmin2027x';
const ADMIN_PASSWORD = 'BenchAdmin2027y';
const TEACHER_INITIAL = 'BenchTeach2027a';
const TEACHER_PASSWORD = 'BenchTeach2027b';
const STUDENT_INITIAL = 'BenchStud2027a';
const STUDENT_PASSWORD = 'BenchStud2027b';

if (!fs.existsSync(path.join(DATA, 'bank'))) {
    console.error(`找不到夹具：${path.join(DATA, 'bank')}（先跑 node scripts/v4/make-fixtures.mjs）`);
    process.exit(2);
}

// 夹具不带试卷树：写一份最小 papers.json（仅 1 套试卷，20 题），供 publish / my-papers 计时用
// 每次运行重建（上一次运行的 publishedBy 属于旧临时 state 的账号，避免 403）
const PAPER_ID = 'BP-P1';
const papersFile = path.join(DATA, '工具箱', '试卷', 'papers.json');
const paperIds = fs.readdirSync(path.join(DATA, 'bank')).filter((name) => /^[A-Z0-9-]+$/.test(name)).sort().slice(0, 20);
fs.rmSync(`${papersFile}.bak`, { force: true });
fs.mkdirSync(path.dirname(papersFile), { recursive: true });
fs.writeFileSync(papersFile, JSON.stringify({
    version: 1,
    paperTree: { nodes: [{ id: PAPER_ID, type: 'paper', name: '基准试卷', ids: paperIds, exportConfig: {} }] },
    sourceGroups: {}
}, null, 2), 'utf8');

const agent = new http.Agent({ keepAlive: true, maxSockets: 20 });
function request(urlPath, { method = 'GET', body = null, session = null } = {}) {
    return new Promise((resolve) => {
        const payload = body === null ? null : JSON.stringify(body);
        const headers = {};
        if (payload !== null) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = Buffer.byteLength(payload);
        }
        if (session?.cookie) headers.cookie = session.cookie;
        if (session?.csrf) headers['x-csrf-token'] = session.csrf;
        const req = http.request(`${BASE}${urlPath}`, { method, agent, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = text ? JSON.parse(text) : null; } catch { json = null; }
                const setCookie = res.headers['set-cookie'];
                const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
                const m = /pb4_sid=([^;]*)/.exec(String(rawCookie ?? ''));
                resolve({ status: res.statusCode, text, json, cookie: m ? `pb4_sid=${m[1]}` : '' });
            });
        });
        req.setTimeout(120000, () => { req.destroy(); resolve({ status: 0, text: 'timeout', json: null, cookie: '' }); });
        req.on('error', (e) => resolve({ status: 0, text: String(e?.message ?? e), json: null, cookie: '' }));
        if (payload !== null) req.write(payload);
        req.end();
    });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (values, p) => {
    if (values.length === 0) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const summarize = (ms) => ({ n: ms.length, p50Ms: Number(pct(ms, 50).toFixed(2)), p95Ms: Number(pct(ms, 95).toFixed(2)), maxMs: Number(Math.max(...ms).toFixed(2)) });

async function timed(label, fn, n = 1) {
    const ms = [];
    let last = null;
    for (let i = 0; i < n; i += 1) {
        const t0 = performance.now();
        last = await fn(i);
        ms.push(performance.now() - t0);
    }
    return { seconds: summarize(ms.map((v) => Number(v.toFixed(2)))), last };
}

async function login(username, password) {
    const t0 = performance.now();
    const res = await request('/physics-bank-v4/auth/login', { method: 'POST', body: { username, password } });
    const ms = Number((performance.now() - t0).toFixed(2));
    if (res.status !== 200 || !res.json?.ok) throw new Error(`登录失败 ${username} status=${res.status} ${String(res.text).slice(0, 160)}`);
    return { session: { cookie: res.cookie, csrf: res.json.data?.csrfToken ?? '' }, ms, mustChangePassword: Boolean(res.json.data?.mustChangePassword) };
}

async function loginAndPrepare(username, initial, next) {
    const first = await login(username, initial);
    if (!first.mustChangePassword) return { session: first.session, ms: [first.ms] };
    const changed = await request('/physics-bank-v4/auth/change-password', {
        method: 'POST',
        session: first.session,
        body: { oldPassword: initial, newPassword: next }
    });
    if (changed.status !== 200 || !changed.json?.ok) throw new Error(`改密失败 ${username} status=${changed.status} ${changed.text.slice(0, 160)}`);
    const second = await login(username, next);
    return { session: { cookie: second.session.cookie || changed.cookie, csrf: second.session.csrf || changed.json?.data?.csrfToken || '' }, ms: [first.ms, second.ms] };
}

function spawnServer() {
    const env = {
        ...process.env,
        PB_V4: '1',
        PB_DATA_ROOT: DATA,
        PB_STATE_DIR: STATE_DIR,
        PB3_STATE_DIR: STATE_DIR,
        DSH_HOME: path.join(STATE_DIR, 'dsh'),
        PHYSICS_BANK_ROOT: DATA,
        PB_HOST: '127.0.0.1',
        PB_PORT: String(PORT),
        PB4_ADMIN_INITIAL_PASSWORD: ADMIN_INITIAL
    };
    delete env.PB_CONFIG;
    delete env.PB_PROD_DATA_ROOT;
    delete env.PB_V4_DEV_GUARD;
    const child = spawn(process.execPath, [path.join(ROOT, 'runtime', 'server.cjs'), `--port=${PORT}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => { log += d; if (log.length > 20000) log = log.slice(-10000); });
    child.stderr.on('data', (d) => { log += d; if (log.length > 20000) log = log.slice(-10000); });
    return { child, getLog: () => log };
}

const checks = [];
function check(name, ok, detail = '') {
    checks.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

const result = { generatedAt: new Date().toISOString(), dataDir: DATA, node: process.version, port: PORT };
fs.rmSync(STATE_DIR, { recursive: true, force: true });

const server = spawnServer();
try {
    // 等服务起来
    let health = null;
    for (let i = 0; i < 600; i += 1) {
        const res = await request('/healthz');
        if (res.status === 200) { health = res.json; break; }
        await sleep(100);
    }
    if (!health) throw new Error('服务未起：' + server.getLog().slice(-1500));

    // 管理员首登改密
    const admin = await loginAndPrepare('admin', ADMIN_INITIAL, ADMIN_PASSWORD);
    result.adminLoginMs = admin.ms;

    // 等索引就绪
    let status = null;
    for (let i = 0; i < 1200; i += 1) {
        const res = await request('/physics-bank-v4/index/status', { session: admin.session });
        if (res.status === 200 && res.json?.data) {
            status = res.json.data;
            if (status.ready === true && status.gramsReady === true) break;
        }
        await sleep(250);
    }
    check('索引就绪（5 万题）', Boolean(status && status.ready && status.gramsReady), `count=${status?.count} grams=${status?.grams} rss=${status?.rssMB}MB`);
    result.index = { count: status?.count ?? 0, grams: status?.grams ?? 0, rssMB: status?.rssMB ?? 0, heapUsedMB: status?.heapUsedMB ?? 0 };

    // 建老师 + 学生（teacherId 关联），并首登改密
    const tRes = await request('/physics-bank-v4/users', { method: 'POST', session: admin.session, body: { username: 'bp_teacher', displayName: '基准教师', role: 'teacher', initialPassword: TEACHER_INITIAL } });
    if (tRes.status !== 201) throw new Error(`建教师失败 ${tRes.status} ${tRes.text.slice(0, 200)}`);
    const teacherId = tRes.json.data.id;
    // M8：教师只能发布「我的试卷」里的卷：把基准试卷挪进本人空间根（建号时 ensureFor 已创建根）
    try {
        const raw = JSON.parse(fs.readFileSync(papersFile, 'utf8'));
        const own = `own-${teacherId}`;
        if (!raw.paperTree.nodes.some((n) => n.id === own)) {
            raw.paperTree.nodes.push({ id: own, type: 'folder', name: '我的试卷', parent: null, ownerId: teacherId, space: true, locked: true });
        }
        const node = raw.paperTree.nodes.find((n) => n.id === PAPER_ID);
        if (node) node.parent = own;
        fs.writeFileSync(papersFile, JSON.stringify(raw, null, 2));
    } catch { /* 夹具调整失败会在后续 publish 断言暴露 */ }
    const sRes = await request('/physics-bank-v4/users', { method: 'POST', session: admin.session, body: { username: 'bp_student', displayName: '基准学生', role: 'student', teacherId, initialPassword: STUDENT_INITIAL } });
    if (sRes.status !== 201) throw new Error(`建学生失败 ${sRes.status} ${sRes.text.slice(0, 200)}`);
    const teacher = await loginAndPrepare('bp_teacher', TEACHER_INITIAL, TEACHER_PASSWORD);
    const student = await loginAndPrepare('bp_student', STUDENT_INITIAL, STUDENT_PASSWORD);

    // 1) 登录耗时（scrypt）：连续 60 次学生登录（同时写入 60 条审计）
    const loginMs = [];
    let lastStudent = student.session;
    for (let i = 0; i < 60; i += 1) {
        const r = await login('bp_student', STUDENT_PASSWORD);
        loginMs.push(r.ms);
        lastStudent = r.session;
    }
    result.login = summarize(loginMs);
    console.log(`login ×60：p50=${result.login.p50Ms}ms p95=${result.login.p95Ms}ms max=${result.login.maxMs}ms`);

    // 2) admin/overview
    const ov = await timed('overview', () => request('/physics-bank-v4/admin/overview', { session: admin.session }), 10);
    const ovData = ov.last?.json?.data ?? {};
    check('admin/overview 200 且题数=夹具', ov.last?.status === 200 && Number(ovData.questions?.count) === Number(status?.count), `count=${ovData.questions?.count} status=${ov.last?.status}`);
    result.overview = ov.seconds;

    // 3) admin/audit（已有 ≥60 条登录审计）
    const au = await timed('audit', () => request('/physics-bank-v4/admin/audit?pageSize=50', { session: admin.session }), 5);
    const auData = au.last?.json?.data ?? {};
    check('admin/audit 200 且 total≥60', au.last?.status === 200 && Number(auData.total) >= 60, `total=${auData.total}`);
    result.audit = { ...au.seconds, total: Number(auData.total ?? 0) };

    // 4) publish 写入（教师发布自己的试卷）
    const pub = await timed('publish', () => request(`/physics-bank-v4/papers/${PAPER_ID}/publish`, { method: 'POST', session: teacher.session, body: { audience: 'my_students', answerOverride: 'inherit' } }), 1);
    const pubData = pub.last?.json?.data ?? {};
    check('publish 写入 200 且已发布', pub.last?.status === 200 && pub.last?.json?.ok === true && pubData?.publish?.status === 'published', `status=${pub.last?.status}`);
    result.publish = { ...pub.seconds, status: pubData?.publish?.status ?? '' };

    // 5) 学生 my-papers 列表
    const mp = await timed('my-papers', () => request('/physics-bank-v4/my-papers', { session: lastStudent }), 10);
    const mpData = mp.last?.json?.data ?? {};
    check('学生 my-papers 200 且含已发布试卷', mp.last?.status === 200 && Array.isArray(mpData.items) && mpData.items.some((it) => it.paperId === PAPER_ID), `items=${(mpData.items ?? []).length}`);
    result.myPapers = { ...mp.seconds, items: (mpData.items ?? []).length };

    // 6) 学生 item-texts 剥宏（20 题；与管理员原文对比）
    const ids = paperIds.length > 0 ? paperIds : fs.readdirSync(path.join(DATA, 'bank')).filter((n) => /^[A-Z0-9-]+$/.test(n)).sort().slice(0, 20);
    const raw = await request('/physics-bank/item-texts', { method: 'POST', session: admin.session, body: { ids } });
    const rawTexts = raw.json?.texts ?? raw.json?.data?.texts ?? {};
    const st = await timed('itemTexts', () => request('/physics-bank/item-texts', { method: 'POST', session: lastStudent, body: { ids } }), 5);
    const stTexts = st.last?.json?.texts ?? st.last?.json?.data?.texts ?? {};
    const macroRe = /\\(djykh|djytk|djyda|djyjiexi)\b/;
    const rawHasMacro = Object.values(rawTexts).some((t) => typeof t === 'string' && macroRe.test(t));
    const studentHasMacro = Object.values(stTexts).some((t) => typeof t === 'string' && macroRe.test(t));
    const gotAll = ids.every((id) => typeof stTexts[id] === 'string' && stTexts[id].length > 0);
    check('学生 item-texts 200、20 题文本非空、无答案宏', st.last?.status === 200 && gotAll && !studentHasMacro, `rawHasMacro=${rawHasMacro} studentHasMacro=${studentHasMacro}`);
    const rawLen = Object.values(rawTexts).reduce((acc, t) => acc + (typeof t === 'string' ? t.length : 0), 0);
    const stuLen = Object.values(stTexts).reduce((acc, t) => acc + (typeof t === 'string' ? t.length : 0), 0);
    result.itemTexts = { ...st.seconds, rawChars: rawLen, studentChars: stuLen, rawHasMacro, studentHasMacro };

    // 7) admin/reindex reconcile
    // 首登新 state（无 stat 缓存）时 store 会在启动 1.5s 后自动跑一次 reconcile（50k 目录扫盘较久），
    // 此时手动 reconcile 会回 skipped:true → 轮询到它空闲，再计一次真实耗时。
    let rxMs = 0;
    let rxData = null;
    let rxStatus = 0;
    let rxSkipped = 0;
    const rxDeadline = Date.now() + 180000;
    while (Date.now() < rxDeadline) {
        const t0 = performance.now();
        const res = await request('/physics-bank-v4/admin/reindex', { method: 'POST', session: admin.session, body: { mode: 'reconcile' } });
        const d = res.json?.data ?? {};
        if (res.status === 200 && res.json?.ok === true && d.skipped !== true) {
            rxMs = Number((performance.now() - t0).toFixed(2));
            rxData = d;
            rxStatus = res.status;
            break;
        }
        rxSkipped += 1;
        await sleep(1000);
    }
    check('reindex reconcile 200', rxStatus === 200 && rxData !== null, `skippedTimes=${rxSkipped} added=${rxData?.added} updated=${rxData?.updated} removed=${rxData?.removed} statFilled=${rxData?.statFilled} ms=${rxData?.ms}`);
    result.reindex = { ms: rxMs, skippedTimes: rxSkipped, ...(rxData ?? {}) };

    const failed = checks.filter((c) => !c.ok);
    result.checks = checks;
    result.ok = failed.length === 0;
    if (OUT) {
        fs.mkdirSync(path.dirname(OUT), { recursive: true });
        fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
        console.log(`结果已写入：${OUT}`);
    } else {
        console.log(JSON.stringify(result, null, 2));
    }
    process.exitCode = result.ok ? 0 : 1;
} catch (error) {
    console.error('bench-api 失败：' + (error?.stack ?? error));
    console.error(server.getLog().slice(-2000));
    process.exitCode = 1;
} finally {
    server.child.kill('SIGKILL');
    await sleep(300);
    fs.rmSync(STATE_DIR, { recursive: true, force: true });
}
