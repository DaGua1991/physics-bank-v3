#!/usr/bin/env node
'use strict';

/**
 * 物理题库 v3 · Windows 一键部署（检查 → 依赖 → 配置 → 启动 → 验证）。
 *
 * 用法（在解压后的 physics-bank-v3 目录下）：
 *   node scripts\setup-windows.cjs
 * 可选参数：
 *   --bank-root <目录>  直接写入题库根（含 bank\ 子目录的那一层）；不传则由网页首次向导设置
 *   --skip-deps        跳过 Python 公共依赖安装（仅用浏览/组卷/编辑等主流程时可用）
 *   --no-start         只做检查与依赖，不启动服务
 *   --dry-run          只打印检查结果，不做任何写入/安装/启动（非 Windows 本机自检用）
 *   --timeout <秒>     等待服务就绪的秒数，默认 20
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const STATE_DIR = path.resolve(process.env.PB3_STATE_DIR || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.physics-bank-v3'));
const PORT = process.env.PB3_PORT || '8799';
const URL = `http://127.0.0.1:${PORT}/physics-bank-v2/`;
const HEALTH = `http://127.0.0.1:${PORT}/healthz`;
const SETUP = path.join(ROOT, 'scripts', 'setup-windows.cjs');

const ARGS = process.argv.slice(2);
const has = (flag) => ARGS.includes(flag);
const valueOf = (flag) => {
    const i = ARGS.indexOf(flag);
    return i >= 0 && i + 1 < ARGS.length ? ARGS[i + 1] : '';
};
const SKIP_DEPS = has('--skip-deps');
const NO_START = has('--no-start');
const DRY = has('--dry-run');
const BANK_ROOT_ARG = valueOf('--bank-root');
const WAIT_SEC = Math.max(3, parseInt(valueOf('--timeout') || '20', 10) || 20);

const log = (s) => console.log(s);
const step = (n, title) => log(`\n[${n}/5] ${title}`);

function httpGet(url, timeoutMs = 2500) {
    return new Promise((resolve) => {
        const req = http.get(url, (res) => {
            let body = '';
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode || 0, body }));
        });
        req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, body: '' }); });
        req.on('error', () => resolve({ status: 0, body: '' }));
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 1 · Node.js */
function checkNode() {
    const major = Number(String(process.versions.node).split('.')[0]);
    if (major < 18) {
        log(`  [失败] Node.js 版本过低：当前 v${process.versions.node}，需要 18 及以上。请到 https://nodejs.org 安装 LTS 后重开命令行。`);
        return false;
    }
    log(`  [OK] Node.js v${process.versions.node}`);
    return true;
}

/** 2 · Python + 公共依赖 deps/python */
function findBasePython() {
    const probe = (bin, args) => {
        const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 15000 });
        return r.status === 0 && String(r.stdout || '').trim() ? String(r.stdout).trim() : '';
    };
    return process.env.PHYSICS_DEPS_PYTHON || probe('py', ['-3', '-c', 'import sys;print(sys.executable)'])
        || probe('python', ['-c', 'import sys;print(sys.executable)']) || '';
}

function handleDeps() {
    const base = findBasePython();
    const depsPy = path.join(ROOT, 'deps', 'python', 'Scripts', 'python.exe');
    const depsCts = path.join(ROOT, 'scripts', 'deps-python.cjs');
    const importCheck = (bin) => spawnSync(bin, ['-c', 'import numpy, scipy, PIL, pymupdf, zxingcpp'], { stdio: 'ignore', timeout: 60000 }).status === 0;

    if (fs.existsSync(depsPy) && importCheck(depsPy)) {
        log(`  [OK] 公共 Python 依赖已就绪：${depsPy}`);
        return true;
    }
    if (SKIP_DEPS) {
        log('  [跳过] --skip-deps：未安装公共 Python 依赖（PDF 精确配图 / 判卷扫描 / 图片识别不可用，主流程不受影响）。');
        return true;
    }
    if (!base) {
        log('  [跳过] 未检测到 Python 3：主流程（浏览 / 组卷 / 编辑 / 换图框选）可正常使用。');
        log('         如需 PDF 精确配图、判卷扫描、图片识别：安装 Python 3.12+（建议 3.13）（勾选 Add python.exe to PATH）后重跑本脚本。');
        return true;
    }
    log(`  基础 Python：${base}`);
    if (DRY) {
        log(`  [dry-run] 将执行：node scripts\\deps-python.cjs（venv 落点 deps\\python，依赖数 ${fs.existsSync(path.join(ROOT, 'deps', 'python', 'requirements.txt')) ? '见 requirements.txt' : '缺失'}）`);
        return true;
    }
    const r = spawnSync(process.execPath, [depsCts], { cwd: ROOT, stdio: 'inherit', timeout: 900000 });
    if (r.status !== 0) {
        log('  [警告] 公共依赖安装失败（不影响主流程启动）。可稍后手动重跑：scripts\\deps-python.cmd');
        return true;
    }
    log('  [OK] 公共 Python 依赖安装完成（deps\\python）');
    return true;
}

/** 3 · Ghostscript（可选） */
function detectGhostscript() {
    if (process.env.GS_BIN && fs.existsSync(process.env.GS_BIN)) return process.env.GS_BIN;
    try {
        const r = spawnSync('where', ['gswin64c'], { encoding: 'utf8', timeout: 5000 });
        const first = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (r.status === 0 && first) return first;
    } catch { /* 继续扫安装目录 */ }
    const roots = [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'];
    for (const base of roots) {
        try {
            for (const name of fs.readdirSync(base)) {
                if (!/^gs/i.test(name)) continue;
                const exe = path.join(base, name, 'bin', 'gswin64c.exe');
                if (fs.existsSync(exe)) return exe;
            }
        } catch { /* 目录不存在 */ }
    }
    return '';
}

function handleGhostscript() {
    const gs = detectGhostscript();
    if (gs) {
        process.env.GS_BIN = gs; // 传给随后启动的服务进程
        log(`  [OK] Ghostscript：${gs}`);
        log('         如需长期生效（下次启动免本脚本），可在命令行执行：setx GS_BIN "' + gs.replace(/"/g, '') + '"');
    } else {
        log('  [跳过] 未检测到 Ghostscript（gswin64c）：PDF 转图 / 图片转换相关功能不可用；');
        log('         安装后重跑本脚本，或设置环境变量 GS_BIN 指向 gswin64c.exe。');
    }
    return true;
}

/** 4 · 配置检查（状态目录 / 题库根） */
function checkConfig() {
    const settingsFile = path.join(STATE_DIR, 'settings.json');
    if (!DRY && !fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
    log(`  状态目录：${STATE_DIR}`);
    log(`  配置来源优先级：PHYSICS_BANK_ROOT 环境变量 > settings.json > 网页首次向导`);

    if (BANK_ROOT_ARG) {
        const bankDir = path.join(BANK_ROOT_ARG, 'bank');
        if (!fs.existsSync(bankDir)) {
            log(`  [失败] --bank-root 指向的目录缺少 bank\\ 子目录：${BANK_ROOT_ARG}`);
            log('         注意：题库根应指向「包含 bank\\ 的那一层」，不是 bank\\ 本身。');
            return false;
        }
        if (!DRY) {
            process.env.PB3_STATE_DIR = STATE_DIR;
            const configStore = require(path.join(ROOT, 'runtime', 'config-store.cjs'));
            configStore.setBankRoot(BANK_ROOT_ARG);
        }
        log(`  [OK] 已写入题库根：${BANK_ROOT_ARG}`);
        return true;
    }
    if (process.env.PHYSICS_BANK_ROOT) {
        const ok = fs.existsSync(path.join(process.env.PHYSICS_BANK_ROOT, 'bank'));
        log(`  ${ok ? '[OK]' : '[警告]'} PHYSICS_BANK_ROOT=${process.env.PHYSICS_BANK_ROOT}${ok ? '' : '（缺少 bank\\ 子目录，请核对）'}`);
        return ok;
    }
    try {
        const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        if (settings.bankRoot) {
            const ok = fs.existsSync(path.join(settings.bankRoot, 'bank'));
            log(`  ${ok ? '[OK]' : '[警告]'} settings.json 题库根：${settings.bankRoot}${ok ? '' : '（缺少 bank\\ 子目录）'}`);
            return ok;
        }
    } catch { /* 未配置 */ }
    log('  [待办] 尚未配置题库根：首次打开网页会出现启动向导，在向导中填写题库根目录并保存；');
    log(`${DRY ? '         ' : ''}也可用：node scripts\\setup-windows.cjs --bank-root "D:\\物理题库\\physics-bank" 直接写入。`);
    return true;
}

/** 5 · 启动 + 验证 */
async function startAndVerify() {
    if (DRY) {
        log('  [dry-run] 将执行：node scripts\\service-cli.cjs start，并验证 /healthz 与首页。');
        return true;
    }
    if (NO_START) {
        log('  [跳过] --no-start：不启动服务。');
        return true;
    }
    const cli = path.join(ROOT, 'scripts', 'service-cli.cjs');
    const r = spawnSync(process.execPath, [cli, 'start'], { cwd: ROOT, stdio: 'inherit', timeout: 90000 });
    if (r.status !== 0) {
        log('  [失败] 服务启动失败，请运行 node scripts\\service-cli.cjs logs 查看日志。');
        return false;
    }

    let health = null;
    const deadline = Date.now() + WAIT_SEC * 1000;
    while (Date.now() < deadline) {
        const res = await httpGet(HEALTH);
        if (res.status === 200) { try { health = JSON.parse(res.body); break; } catch { /* 重试 */ } }
        await sleep(300);
    }
    if (!health || health.ok !== true) {
        log('  [失败] /healthz 不可达或未返回 ok:true。');
        return false;
    }
    const page = await httpGet(URL, 5000);
    log(`  [OK] /healthz 200：routes=${health.routes}，bankRoot=${health.bankRoot || '(未配置，等待网页向导)'}`);
    log(`  [OK] 首页 /physics-bank-v2/ → HTTP ${page.status}${page.status === 200 ? '' : '（异常）'}`);
    log(`\n部署完成：${URL}`);
    return page.status === 200;
}

async function main() {
    log('物理题库 v3 · Windows 一键部署');
    log(`项目目录：${ROOT}`);
    if (process.platform !== 'win32' && !DRY) {
        log('本脚本面向 Windows；当前不是 Windows 平台。在本机请直接运行 npm run start（或加 --dry-run 预览检查项）。');
        return 2;
    }

    step(1, '检查 Node.js');
    if (!checkNode()) return 1;

    step(2, 'Python 与公共依赖（可选，解锁 PDF 配图 / 判卷扫描 / 识别）');
    handleDeps();

    step(3, 'Ghostscript（可选，PDF 转图）');
    handleGhostscript();

    step(4, '配置检查（状态目录 / 题库根）');
    if (!checkConfig()) return 1;

    step(5, '启动服务并验证');
    const ok = await startAndVerify();
    if (!ok) return 1;
    log('\n后续：');
    log(`  浏览器打开 ${URL}（若未配置题库根，按首次向导填写）`);
    log('  管理命令：npm run status | health | logs | stop | restart');
    return 0;
}

main().then((code) => process.exit(code)).catch((error) => {
    console.error(String(error && error.stack ? error.stack : error));
    process.exit(1);
});
