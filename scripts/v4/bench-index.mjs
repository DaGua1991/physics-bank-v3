#!/usr/bin/env node
/**
 * M1 索引基准（CR-01）。
 * 用法：
 *   node scripts/v4/bench-index.mjs [--data DIR] [--mode v4|v3|both] [--conc 50] [--seconds 30] [--out FILE] [--port 18797]
 * 说明：
 *   - 默认 data = <os.tmpdir>/v4-fixture（由 scripts/v4/make-fixtures.mjs 生成）
 *   - 在临时 state 目录跑，不碰生产、不碰沙箱配置；夹具本身可丢弃（用完 --clean）
 *   - v4 阶段：删掉旧快照 → 冷构建计时 → 等 gramsReady → 并发压测 → 重启计时（快照装载）→ 增量微基准
 *   - v3 阶段：不设 PB_V4，同一数据目录（读 v4 写出的 index.json），顺序请求若干次取单次耗时
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DATA = path.resolve(arg('data', path.join(os.tmpdir(), 'v4-fixture')));
const MODE = arg('mode', 'both');
const CONC = Number(arg('conc', '50'));
const SECONDS = Number(arg('seconds', '30'));
const OUT = arg('out', '');
const PORT = Number(arg('port', '18797'));
const BASE = `http://127.0.0.1:${PORT}`;
const STATE_DIR = path.join(os.tmpdir(), `v4-bench-state-${process.pid}`);

if (!fs.existsSync(path.join(DATA, 'bank'))) {
    console.error(`找不到夹具：${path.join(DATA, 'bank')}（先跑 node scripts/v4/make-fixtures.mjs）`);
    process.exit(2);
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
// M2 起 v4 全接口需登录：基准在临时 state 里首启会生成 admin，口令由环境注入（仅临时目录，不触碰生产/沙箱配置）
// 首启账号带 mustChangePassword，守卫会拦下其它接口 → 登录后先改密再压测
const BENCH_INITIAL_PASSWORD = 'Bench-Pass-2027x';
const BENCH_ADMIN_PASSWORD = 'Bench-Pass-2027y';
let authCookie = '';
function request(url, { method = 'GET', body = null, headers = {} } = {}) {
    return new Promise((resolve) => {
        const payload = body ? JSON.stringify(body) : null;
        const merged = { ...headers };
        if (payload) {
            merged['content-type'] = 'application/json';
            merged['content-length'] = Buffer.byteLength(payload);
        }
        if (authCookie) merged.cookie = authCookie;
        const req = http.request(url, { method, agent, headers: merged }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), setCookie: res.headers['set-cookie'] ?? null }));
        });
        req.setTimeout(120000, () => { req.destroy(); resolve({ status: 0, text: 'timeout' }); });
        req.on('error', (error) => resolve({ status: 0, text: String(error?.message ?? error) }));
        if (payload) req.write(payload);
        req.end();
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function spawnServer({ withV4 }) {
    const env = {
        ...process.env,
        PB3_STATE_DIR: STATE_DIR,
        DSH_HOME: path.join(STATE_DIR, 'dsh'),
        PHYSICS_BANK_ROOT: DATA,
        PB_HOST: '127.0.0.1',
        PB_PORT: String(PORT)
    };
    delete env.PB_CONFIG;
    delete env.PB_PROD_DATA_ROOT;
    delete env.PB_V4_DEV_GUARD;
    if (withV4) {
        env.PB_V4 = '1';
        env.PB_DATA_ROOT = DATA;
        env.PB_STATE_DIR = STATE_DIR;
        env.PB4_ADMIN_INITIAL_PASSWORD = BENCH_INITIAL_PASSWORD;
    } else {
        delete env.PB_V4;
        delete env.PB_DATA_ROOT;
        delete env.PB_STATE_DIR;
    }
    const child = spawn(process.execPath, [path.join(ROOT, 'runtime', 'server.cjs'), `--port=${PORT}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => { log += d; if (log.length > 20000) log = log.slice(-10000); });
    child.stderr.on('data', (d) => { log += d; if (log.length > 20000) log = log.slice(-10000); });
    return { child, getLog: () => log };
}

async function waitHttp(pathname, timeoutMs = 180000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const res = await request(`${BASE}${pathname}`);
        if (res.status === 200) return res;
        if (Date.now() > deadline) return { status: 0, text: 'timeout' };
        await sleep(100);
    }
}

const cookieFrom = (res) => {
    const cookie = Array.isArray(res.setCookie) ? res.setCookie[0] : res.setCookie;
    return String(cookie ?? '').split(';')[0];
};

async function loginAdmin() {
    authCookie = '';
    // 1) 先试"已改密"口令（同一次运行里重启后的第二阶段，state 已保存新口令）
    let res = await request(`${BASE}/physics-bank-v4/auth/login`, { method: 'POST', body: { username: 'admin', password: BENCH_ADMIN_PASSWORD } });
    if (res.status === 200) {
        authCookie = cookieFrom(res);
        if (!authCookie) throw new Error('登录响应未下发 Cookie');
        return;
    }
    // 2) 新 state：用注入的首启口令登录，随后必须先改密（否则其它接口 403 MUST_CHANGE_PASSWORD）
    res = await request(`${BASE}/physics-bank-v4/auth/login`, { method: 'POST', body: { username: 'admin', password: BENCH_INITIAL_PASSWORD } });
    if (res.status !== 200) throw new Error(`登录失败 status=${res.status} body=${String(res.text).slice(0, 200)}`);
    authCookie = cookieFrom(res);
    if (!authCookie) throw new Error('登录响应未下发 Cookie');
    const changed = await request(`${BASE}/physics-bank-v4/auth/change-password`, { method: 'POST', body: { oldPassword: BENCH_INITIAL_PASSWORD, newPassword: BENCH_ADMIN_PASSWORD } });
    if (changed.status !== 200) throw new Error(`首启改密失败 status=${changed.status} body=${String(changed.text).slice(0, 200)}`);
    const freshCookie = cookieFrom(changed);
    if (freshCookie) authCookie = freshCookie;
}

async function waitStatus(predicate, timeoutMs = 600000) {    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const res = await request(`${BASE}/physics-bank-v4/index/status`);
        if (res.status === 200) {
            try {
                const parsed = JSON.parse(res.text);
                // M2 起响应统一包装为 { ok: true, data: {...} }
                const json = parsed && typeof parsed === 'object' && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
                if (predicate(json)) return json;
            } catch { /* ignore */ }
        }
        if (Date.now() > deadline) return null;
        await sleep(200);
    }
}

function percentile(values, p) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function summarize(latencies) {
    const total = latencies.length;
    const failed = latencies.filter((value) => value < 0).length;
    const ok = latencies.filter((value) => value >= 0);
    const sum = ok.reduce((acc, value) => acc + value, 0);
    return {
        requests: total,
        failed,
        rps: 0,
        avgMs: ok.length ? Number((sum / ok.length).toFixed(2)) : 0,
        p50Ms: percentile(ok, 50),
        p95Ms: percentile(ok, 95),
        p99Ms: percentile(ok, 99),
        maxMs: ok.length ? ok[ok.length - 1] : 0
    };
}

async function runLoad(name, urlPath, { conc, seconds }) {
    const latencies = [];
    let stop = false;
    const startedAt = Date.now();
    const workers = Array.from({ length: conc }, async () => {
        while (!stop) {
            const t0 = performance.now();
            const res = await request(`${BASE}${urlPath}`);
            const dt = performance.now() - t0;
            latencies.push(res.status === 200 ? dt : -1);
        }
    });
    await sleep(seconds * 1000);
    stop = true;
    await Promise.all(workers);
    const elapsed = (Date.now() - startedAt) / 1000;
    const summary = summarize(latencies);
    summary.rps = Number((summary.requests / elapsed).toFixed(1));
    console.log(`  [${name}] conc=${conc} ${seconds}s → ${summary.requests} req, failed=${summary.failed}, rps=${summary.rps}, avg=${summary.avgMs}ms, p50=${summary.p50Ms}ms, p95=${summary.p95Ms}ms, p99=${summary.p99Ms}ms`);
    return { name, url: urlPath, concurrency: conc, seconds, ...summary };
}

const result = { generatedAt: new Date().toISOString(), dataDir: DATA, node: process.version, mode: MODE };

// 清理旧快照（保证冷构建可测）
for (const file of [path.join(DATA, 'index.json'), path.join(DATA, 'index.csv'), path.join(DATA, 'fixture.json')]) {
    if (file.endsWith('fixture.json')) continue;
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
}
fs.rmSync(STATE_DIR, { recursive: true, force: true });

if (MODE === 'v4' || MODE === 'both') {
    console.log('— v4 冷构建（无快照）—');
    const t0 = Date.now();
    let server = spawnServer({ withV4: true });
    const bootHealth = await waitHttp('/healthz', 120000);
    if (bootHealth.status !== 200) {
        console.error('v4 服务未起：\n' + server.getLog().slice(-2000));
        server.child.kill('SIGKILL');
        process.exit(1);
    }
    await loginAdmin();
    let status = await waitStatus((s) => s.ready === true, 600000);
    result.coldBuildMs = Date.now() - t0;
    if (!status) {
        console.error('v4 未就绪，服务日志：\n' + server.getLog().slice(-2000));
        server.child.kill('SIGKILL');
        process.exit(1);
    }
    const statusFull = await waitStatus((s) => s.gramsReady === true, 600000);
    result.gramsBuildMsAfterReady = Date.now() - t0 - result.coldBuildMs;
    result.v4 = { cold: { count: statusFull.count, grams: statusFull.grams, rssMB: statusFull.rssMB, heapUsedMB: statusFull.heapUsedMB, buildWallMs: result.coldBuildMs, status: statusFull } };
    console.log(`  冷构建完成：${statusFull.count} 题，ready ${result.coldBuildMs}ms，grams 就绪 +${result.gramsBuildMsAfterReady}ms，rss=${statusFull.rssMB}MB`);

    // 并发压测（v4）
    const payloads = [
        ['list', '/physics-bank/items?page=1&pageSize=50'],
        ['search', '/physics-bank/items?page=1&pageSize=50&q=' + encodeURIComponent('电磁')],
        ['filter', '/physics-bank/items?page=1&pageSize=50&types=' + encodeURIComponent('计算题')]
    ];
    result.v4.load = [];
    for (const [name, url] of payloads) {
        result.v4.load.push(await runLoad(name, url, { conc: CONC, seconds: SECONDS }));
    }
    const statusAfterLoadRaw = JSON.parse((await request(`${BASE}/physics-bank-v4/index/status`)).text);
    const statusAfterLoad = statusAfterLoadRaw?.data ?? statusAfterLoadRaw;
    result.v4.afterLoad = { rssMB: statusAfterLoad.rssMB, heapUsedMB: statusAfterLoad.heapUsedMB };
    console.log(`  压测后 rss=${statusAfterLoad.rssMB}MB heap=${statusAfterLoad.heapUsedMB}MB`);

    server.child.kill('SIGKILL');
    await sleep(500);

    console.log('— v4 快照装载（重启）—');
    const t1 = Date.now();
    server = spawnServer({ withV4: true });
    const warmHealth = await waitHttp('/healthz', 120000);
    if (warmHealth.status !== 200) {
        console.error('v4 重启失败：\n' + server.getLog().slice(-2000));
        server.child.kill('SIGKILL');
        process.exit(1);
    }
    await loginAdmin();
    const warm = await waitStatus((s) => s.ready === true, 60000);
    result.warmStartMs = Date.now() - t1;
    const warmGrams = await waitStatus((s) => s.gramsReady === true, 600000);
    result.warmGramsMs = Date.now() - t1 - result.warmStartMs;
    result.v4.warm = { count: warm?.count ?? 0, rssMB: warmGrams?.rssMB ?? 0, heapUsedMB: warmGrams?.heapUsedMB ?? 0, readyMs: result.warmStartMs, gramsMs: result.warmGramsMs };
    console.log(`  快照装载 ready ${result.warmStartMs}ms，grams +${result.warmGramsMs}ms，rss=${warmGrams?.rssMB}MB`);

    // 单次 list（顺序 10 次）取值
    const seq = [];
    for (let i = 0; i < 10; i += 1) {
        const s0 = performance.now();
        await request(`${BASE}/physics-bank/items?page=1&pageSize=50`);
        seq.push(Number((performance.now() - s0).toFixed(2)));
    }
    result.v4.sequentialListMs = { p50: percentile(seq, 50), p95: percentile(seq, 95), max: Math.max(...seq) };
    console.log(`  顺序 list p50=${result.v4.sequentialListMs.p50}ms p95=${result.v4.sequentialListMs.p95}ms`);

    server.child.kill('SIGKILL');
    await sleep(500);

    // 增量微基准（进程内，直接调 store.applyDelta，走真实读盘+结构更新）
    console.log('— 增量（store.applyDelta）—');
    try {
        const { IndexStore } = await import(path.join(ROOT, 'runtime/v4/index/store.mjs'));
        const { layout } = require(path.join(ROOT, 'runtime/v1/lib/host/paths.cjs'));
        const dirs = layout(DATA);
        const store = new IndexStore({ dirs, stateDir: STATE_DIR, autoTimers: false, autoGrams: true });
        const readyNow = store.start();
        if (!readyNow) await waitFor(() => store.ready, 60000);
        await waitFor(() => store.gramsReady, 600000);
        const names = fs.readdirSync(path.join(DATA, 'bank')).filter((name) => name.startsWith('SYN-')).slice(0, 30);
        const upsertMs = [];
        for (const name of names) {
            const t = performance.now();
            store.applyDelta(dirs, { upsert: [name] });
            upsertMs.push(Number((performance.now() - t).toFixed(2)));
        }
        const t2 = performance.now();
        store._writeSnapshotNow();
        const snapshotMs = Number((performance.now() - t2).toFixed(2));
        const snapBytes = fs.statSync(dirs.indexJson).size;
        const csvBytes = fs.existsSync(dirs.indexCsv) ? fs.statSync(dirs.indexCsv).size : 0;
        store.stop();
        result.delta = {
            samples: upsertMs.length,
            p50Ms: percentile(upsertMs, 50),
            p95Ms: percentile(upsertMs, 95),
            maxMs: Math.max(...upsertMs),
            snapshotWriteMs: snapshotMs,
            snapshotBytes: snapBytes,
            csvBytes
        };
        console.log(`  applyDelta p50=${result.delta.p50Ms}ms p95=${result.delta.p95Ms}ms max=${result.delta.maxMs}ms；写快照 ${snapshotMs}ms，index.json ${(snapBytes / 1048576).toFixed(1)}MB，index.csv ${(csvBytes / 1048576).toFixed(1)}MB`);
    } catch (error) {
        console.error('增量基准失败：' + (error?.stack ?? error));
        result.delta = { error: String(error?.message ?? error) };
    }
}

if (MODE === 'v3' || MODE === 'both') {
    console.log('— v3 基线（PB_V4 未设，读同一 index.json；顺序请求）—');
    authCookie = '';
    const server = spawnServer({ withV4: false });
    const health = await waitHttp('/healthz', 120000);
    if (health.status !== 200) {
        console.error('v3 未起：' + server.getLog().slice(-1500));
        server.child.kill('SIGKILL');
        process.exit(1);
    }
    const seq = [];
    for (let i = 0; i < 3; i += 1) {
        const s0 = performance.now();
        const res = await request(`${BASE}/physics-bank/items?page=1&pageSize=50`);
        if (res.status !== 200) { seq.push(-1); continue; }
        seq.push(Number((performance.now() - s0).toFixed(1)));
    }
    const searchSeq = [];
    for (let i = 0; i < 3; i += 1) {
        const s0 = performance.now();
        const res = await request(`${BASE}/physics-bank/items?page=1&pageSize=50&q=` + encodeURIComponent('电磁'));
        searchSeq.push(res.status === 200 ? Number((performance.now() - s0).toFixed(1)) : -1);
    }
    result.v3 = { sequentialListMs: seq, searchMs: searchSeq };
    console.log(`  v3 顺序 list: ${seq.join(' / ')} ms；search: ${searchSeq.join(' / ')} ms`);
    server.child.kill('SIGKILL');
}

fs.rmSync(STATE_DIR, { recursive: true, force: true });
if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
    console.log(`结果已写入：${OUT}`);
} else {
    console.log(JSON.stringify(result, null, 2));
}

async function waitFor(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (predicate()) return true;
        if (Date.now() > deadline) return false;
        await sleep(20);
    }
}
