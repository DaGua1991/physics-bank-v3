#!/usr/bin/env node
/**
 * v4 doctor：只读环境自检（M0）。
 * 用法：node scripts/v4-doctor.mjs [--json]
 * 退出码：有 fail 项 → 1；否则 0（warn 不阻断，但会列出）。
 * 不做任何写操作（不建目录、不写配置、不碰题库）。
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = require(path.join(ROOT, 'runtime', 'platform.cjs'));
const { loadConfig, redactConfig, V4_VERSION } = await import(path.join(ROOT, 'runtime', 'v4', 'config', 'load.mjs'));

const wantsJson = process.argv.includes('--json');
const checks = [];
const add = (id, title, status, detail, extra) => checks.push({ id, title, status, detail, ...(extra ? { extra } : {}) });

function run(cmd, args = [], timeout = 8000) {
    const result = spawnSync(cmd, args, { encoding: 'utf8', timeout });
    if (result.error) return { ok: false, error: String(result.error.message ?? result.error) };
    return { ok: result.status === 0, status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

function portListening(host, port) {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port });
        const finish = (value) => {
            socket.destroy();
            resolve(value);
        };
        socket.setTimeout(400, () => finish(false));
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}

// 1. Node
{
    const major = Number(process.versions.node.split('.')[0]);
    add('node', 'Node 版本', major >= 18 ? 'ok' : 'fail', `v${process.versions.node}${major >= 18 ? '（≥18 满足）' : '（需要 ≥18）'}`);
}

// 2. 配置
let loaded = null;
let configError = null;
try {
    loaded = loadConfig();
} catch (error) {
    configError = String(error?.message ?? error);
}
{
    if (configError) {
        add('config', '配置加载', 'fail', configError);
    } else if (!loaded || loaded.meta.errors.length > 0) {
        add('config', '配置加载', 'fail', loaded?.meta.errors?.join('；') || '配置无效', { errors: loaded?.meta?.errors ?? [] });
    } else {
        const { meta } = loaded;
        const fromEnv = Object.entries(meta.sources).filter(([, s]) => s === 'env').map(([k]) => k);
        const fromFile = Object.entries(meta.sources).filter(([, s]) => s === 'file').map(([k]) => k);
        add('config', '配置加载', 'ok', `来源文件=${meta.configFile ?? '无'}；env=${fromEnv.join(',') || '无'}；file=${fromFile.join(',') || '无'}`, {
            configFile: meta.configFile,
            warnings: meta.warnings,
            config: redactConfig(loaded.config)
        });
        for (const warning of meta.warnings) add('config-perm', '配置文件权限', 'warn', warning);
    }
}

const config = loaded?.config ?? null;

// 3. dataRoot
{
    if (!config?.dataRoot) {
        add('dataRoot', 'DataRoot', 'fail', '未配置 dataRoot');
    } else {
        let stat = null;
        try { stat = fs.statSync(config.dataRoot); } catch { stat = null; }
        if (!stat || !stat.isDirectory()) {
            add('dataRoot', 'DataRoot', 'fail', `目录不存在：${config.dataRoot}`);
        } else {
            let readable = true;
            let writable = true;
            try { fs.accessSync(config.dataRoot, fs.constants.R_OK); readable = true; } catch { readable = false; }
            try { fs.accessSync(config.dataRoot, fs.constants.W_OK); writable = true; } catch { writable = false; }
            const status = readable && writable ? 'ok' : 'fail';
            add('dataRoot', 'DataRoot', status, `${config.dataRoot}（读=${readable ? 'Y' : 'N'} 写=${writable ? 'Y' : 'N'}）`);
        }
    }
}

// 4. stateDir
{
    if (!config?.stateDir) {
        add('stateDir', '状态目录', 'fail', '未配置 stateDir');
    } else if (fs.existsSync(config.stateDir)) {
        let writable = true;
        try { fs.accessSync(config.stateDir, fs.constants.W_OK); } catch { writable = false; }
        add('stateDir', '状态目录', writable ? 'ok' : 'fail', `${config.stateDir}（已存在，写=${writable ? 'Y' : 'N'}）`);
    } else {
        let parentWritable = false;
        try { fs.accessSync(path.dirname(config.stateDir), fs.constants.W_OK); parentWritable = true; } catch { parentWritable = false; }
        add('stateDir', '状态目录', parentWritable ? 'ok' : 'fail', `${config.stateDir}（尚未创建，父目录写=${parentWritable ? 'Y' : 'N'}）`);
    }
}

// 5. 磁盘
{
    if (config?.dataRoot && fs.existsSync(config.dataRoot)) {
        try {
            const stat = fs.statfsSync(config.dataRoot);
            const freeGb = (stat.bavail * stat.bsize) / 1024 ** 3;
            add('disk', '磁盘余量', freeGb >= 5 ? 'ok' : 'warn', `DataRoot 所在卷剩余 ${freeGb.toFixed(1)} GB（建议 ≥5 GB）`);
        } catch (error) {
            add('disk', '磁盘余量', 'warn', `无法读取磁盘信息：${String(error?.message ?? error)}`);
        }
    } else {
        add('disk', '磁盘余量', 'warn', 'DataRoot 不可用，跳过磁盘检查');
    }
}

// 6. 端口（默认值只定义在 runtime/v4/config/load.mjs，这里不写字面量）
{
    const host = config?.host ?? null;
    const port = config?.port ?? null;
    if (!host || !port) {
        add('port', '目标端口', 'warn', '配置未提供 host/port，跳过端口检查');
    } else {
        const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
        const inUse = await portListening(probeHost, port);
        add('port', '目标端口', inUse ? 'warn' : 'ok', `${host}:${port} ${inUse ? '已被占用（若为本服务自身可忽略）' : '空闲'}`);
    }
}

// 7. Python 与依赖包
{
    const pythonFromConfig = Boolean(config?.pythonBin);
    let bin = '';
    if (pythonFromConfig) bin = config.pythonBin;
    else { try { bin = platform.pythonBin(); } catch { bin = ''; } }
    const pythonSource = pythonFromConfig ? '（来自配置 pythonBin）' : '（自动探测）';
    if (!bin) {
        add('python', 'Python', 'fail', '未找到 python 解释器（可设 PB_PYTHON 或配置 pythonBin 指定）');
    } else {
        const version = run(bin, ['-V']);
        const probe = run(bin, ['-c', "import importlib.util as u;mods=['numpy','PIL','fitz','scipy','zxingcpp'];print(','.join(m for m in mods if u.find_spec(m) is None))"]);
        const missing = (probe.out || '').split(',').map((s) => s.trim()).filter(Boolean);
        const detail = `${bin} ${(version.out || '').split('\n').pop() ?? ''}${pythonSource}`.trim();
        if (!version.ok) {
            add('python', 'Python', 'fail', `解释器不可执行：${bin}`);
        } else if (missing.length > 0) {
            add('python', 'Python', 'warn', `${detail}；缺包：${missing.join('、')}`);
        } else {
            add('python', 'Python', 'ok', `${detail}；关键包齐全`);
        }
    }
}

// 8. XeLaTeX
{
    const bin = config?.xelatexBin || platform.findBinary('xelatex');
    if (!bin) {
        add('xelatex', 'XeLaTeX', 'warn', '未找到 xelatex（导出与编译导出会受影响）');
    } else {
        const version = run(bin, ['--version']);
        add('xelatex', 'XeLaTeX', version.ok ? 'ok' : 'warn', `${bin} ${version.ok ? (version.out.split('\n')[0] ?? '') : '（版本探测失败）'}${config?.xelatexBin ? '（来自配置 xelatexBin）' : '（自动探测）'}`.trim());
    }
}

// 9. Ghostscript
{
    const bin = config?.gsBin || platform.findBinary('gs');
    if (!bin) {
        add('gs', 'Ghostscript', 'warn', '未找到 gs（预览栅格化会受影响）');
    } else {
        const version = run(bin, ['--version']);
        add('gs', 'Ghostscript', version.ok ? 'ok' : 'warn', `${bin} ${version.ok ? (version.out.split('\n')[0] ?? '') : '（版本探测失败）'}${config?.gsBin ? '（来自配置 gsBin）' : '（自动探测）'}`.trim());
    }
}

// 10. 硬编码门禁
{
    const gate = path.join(ROOT, 'scripts', 'check-no-hardcode.mjs');
    if (!fs.existsSync(gate)) {
        add('hardcode', '硬编码门禁', 'warn', '未找到 scripts/check-no-hardcode.mjs（M0 尚未落地时出现）');
    } else {
        const result = run(process.execPath, [gate, '--json'], 20000);
        let parsed = null;
        try { parsed = JSON.parse(result.out); } catch { parsed = null; }
        if (!parsed) {
            add('hardcode', '硬编码门禁', 'fail', `门禁输出无法解析（退出码 ${result.status}）`);
        } else if (parsed.violations > 0) {
            add('hardcode', '硬编码门禁', 'fail', `新增/超出基线命中 ${parsed.violations} 处（基线 ${parsed.baselineHits} 处）`, { details: parsed.details });
        } else {
            add('hardcode', '硬编码门禁', 'ok', `新增 0 处；存量基线 ${parsed.baselineHits} 处（只减不增）`);
        }
    }
}

// 11. Git
{
    const git = platform.findBinary('git');
    if (!git) {
        add('git', 'Git 工作区', 'warn', '未找到 git');
    } else {
        const branch = run(git, ['-C', ROOT, 'rev-parse', '--abbrev-ref', 'HEAD']);
        const head = run(git, ['-C', ROOT, 'rev-parse', '--short', 'HEAD']);
        const dirty = run(git, ['-C', ROOT, 'status', '--porcelain']);
        const changed = (dirty.out || '').split('\n').filter(Boolean).length;
        const detail = `分支 ${branch.out || '?'} @ ${head.out || '?'}；未提交变更 ${changed} 项`;
        add('git', 'Git 工作区', changed === 0 ? 'ok' : 'warn', detail);
    }
}

// 12. v4 空壳
{
    const entry = path.join(ROOT, 'runtime', 'v4', 'index.mjs');
    const flag = process.env.PB_V4 === '1';
    if (!fs.existsSync(entry)) {
        add('v4', 'v4 空壳', 'fail', '缺少 runtime/v4/index.mjs');
    } else {
        add('v4', 'v4 空壳', 'ok', `version=${V4_VERSION}；宿主开关 PB_V4=${flag ? '1（已开）' : '未开（v4 路由不挂载）'}`);
    }
}

const summary = { ok: checks.every((c) => c.status !== 'fail'), version: V4_VERSION, failed: checks.filter((c) => c.status === 'fail').length, warned: checks.filter((c) => c.status === 'warn').length, checks };

if (wantsJson) {
    console.log(JSON.stringify(summary, null, 2));
} else {
    const mark = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
    console.log(`v4 doctor · ${V4_VERSION} · ${summary.ok ? '通过' : '未通过'}`);
    for (const check of checks) console.log(`[${mark[check.status]}] ${check.title.padEnd(12, ' ')} ${check.detail}`);
    console.log(`汇总：fail=${summary.failed} warn=${summary.warned} total=${checks.length}`);
}
process.exit(summary.ok ? 0 : 1);
