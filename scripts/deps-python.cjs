#!/usr/bin/env node
'use strict';

/**
 * 物理题库 v3 · Windows 公共 Python 依赖安装 / 校验（落点 deps/python）。
 *
 * Windows 采用 venv 布局：deps/python/Scripts/python.exe ——
 * 与 runtime/platform.cjs 的 DEPS_PYTHON_BIN 一致，服务进程无需额外 PYTHONPATH。
 * macOS / Linux 请继续用 scripts/deps-python.sh（--target 布局）。
 *
 * 用法：node scripts/deps-python.cjs [--check]
 *   --check  只校验，不安装
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DEPS = path.join(ROOT, 'deps', 'python');
const REQ = path.join(DEPS, 'requirements.txt');
const PY = path.join(DEPS, 'Scripts', 'python.exe');
const MODULES = ['numpy', 'scipy', 'PIL', 'pymupdf', 'zxingcpp'];
const CHECK = process.argv.includes('--check');

function run(bin, args, opts = {}) {
    return spawnSync(bin, args, { encoding: 'utf8', timeout: 120000, ...opts });
}

function ready() {
    if (!fs.existsSync(PY)) return false;
    const r = run(PY, ['-c', `import ${MODULES.join(', ')}`], { timeout: 60000 });
    return r.status === 0;
}

function findBasePython() {
    const env = process.env.PHYSICS_DEPS_PYTHON;
    if (env && fs.existsSync(env)) return env;
    // Windows 官方启动器 py -3
    const py = run('py', ['-3', '-c', 'import sys;print(sys.executable)'], { timeout: 15000 });
    if (py.status === 0 && String(py.stdout || '').trim()) return String(py.stdout).trim();
    // PATH 里的 python（注意 Microsoft Store 的 python 别名会非 0 退出）
    const python = run('python', ['-c', 'import sys;print(sys.executable)'], { timeout: 15000 });
    if (python.status === 0 && String(python.stdout || '').trim()) return String(python.stdout).trim();
    return null;
}

function main() {
    if (process.platform !== 'win32') {
        console.error('[deps-python] 本脚本用于 Windows；当前平台请用 scripts/deps-python.sh');
        return 2;
    }
    if (!fs.existsSync(REQ)) {
        console.error(`[deps-python] 缺少依赖清单：${REQ}`);
        return 1;
    }
    if (ready()) {
        console.log(`deps/python ready: ${PY}`);
        return 0;
    }
    if (CHECK) {
        console.error('deps/python not ready (run scripts\\deps-python.cmd)');
        return 1;
    }

    const base = findBasePython();
    if (!base) {
        console.error('找不到可用的 Python 3 解释器：请安装 Python 3.12+（建议 3.13）（安装时勾选 Add python.exe to PATH），');
        console.error('或设置环境变量 PHYSICS_DEPS_PYTHON 指向 python.exe 后重试。');
        return 1;
    }
    console.log(`base python: ${base}`);
    const ver = run(base, ['-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 12) else 1)'], { timeout: 15000 });
    if (ver.status !== 0) {
        console.error('基础 Python 版本过低：requirements 中 numpy 2.5.5 / scipy 1.18.1 要求 Python >= 3.12。');
        console.error('请安装 Python 3.12 或 3.13 后重试。');
        return 1;
    }

    if (!fs.existsSync(PY)) {
        console.log(`创建 venv：${DEPS}`);
        const venv = run(base, ['-m', 'venv', DEPS], { stdio: 'inherit', timeout: 180000 });
        if (venv.status !== 0 || !fs.existsSync(PY)) {
            console.error('创建 venv 失败（python -m venv）；请确认基础 Python 安装完整。');
            return 1;
        }
    }

    console.log(`安装依赖：${REQ}`);
    const pip = run(PY, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-r', REQ], {
        stdio: 'inherit', timeout: 600000
    });
    if (pip.status !== 0) {
        console.error('pip 安装失败：检查网络；国内可先设置镜像源再重试：');
        console.error('  set PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple');
        return 1;
    }
    if (!ready()) {
        console.error(`安装后仍无法导入 ${MODULES.join(' / ')}`);
        return 1;
    }
    console.log(`deps/python ready: ${PY}`);
    return 0;
}

process.exit(main());
