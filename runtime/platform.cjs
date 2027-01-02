'use strict';

/**
 * 跨平台本机能力（2026-12-03）。
 *
 * 目标机器包括 macOS / Linux 小主机 / Windows，凡是 "打开文件夹 / 结束进程 /
 * 弹系统目录对话框" 都走这里按 process.platform 分派，不再散落 /usr/bin/*。
 * 外部命令仍以 PATH 优先 + 少量常见绝对路径兜底，找不到时返回明确错误，
 * 由调用方降级为手动输入。
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;
let dialogBusy = false;

/** PATH 优先；Windows 用 where，Unix 用 which。 */
function findBinary(name, candidates = []) {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    try {
        const result = spawnSync(finder, [name], { encoding: 'utf8', timeout: 3000 });
        if (result.status === 0) {
            const first = String(result.stdout ?? '').trim().split(/\r?\n/)[0];
            if (first) return first;
        }
    } catch { /* 继续找绝对路径 */ }
    for (const candidate of candidates) {
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
        } catch { /* 继续 */ }
    }
    return null;
}

function run(command, args, options = {}) {
    return new Promise((resolve) => {
        const child = spawn(command, args, {
            stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
            detached: Boolean(options.detached)
        });
        let stdout = '';
        let stderr = '';
        if (child.stdout) child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        if (child.stderr) child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        const timer = setTimeout(() => {
            try { kill(child.pid, 'SIGKILL'); } catch { /* ignore */ }
        }, options.timeoutMs ?? DIALOG_TIMEOUT_MS);
        child.on('error', (error) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: String(error?.message ?? error) });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? -1, stdout, stderr });
        });
        if (options.detached) child.unref();
    });
}

/** 结束进程：Windows 用 taskkill，其它平台用 process.kill。 */
function kill(pid, signal = 'SIGTERM') {
    if (!pid) return false;
    if (process.platform === 'win32') {
        const result = spawnSync('taskkill', ['/PID', String(pid), '/F'], { encoding: 'utf8', timeout: 5000 });
        return result.status === 0;
    }
    try { process.kill(pid, signal); return true; } catch { return false; }
}

/** 按命令行特征结束进程（用于停止 Ollama 这类按进程名找的目标）。 */
function killByPattern(pattern, signal = 'SIGTERM') {
    if (process.platform === 'win32') {
        const name = String(pattern).split(/[\\/]/).pop().replace(/^ollama(\.exe)?$/i, 'ollama.exe');
        const result = spawnSync('taskkill', ['/IM', name, '/F'], { encoding: 'utf8', timeout: 5000 });
        return result.status === 0;
    }
    const pkill = findBinary('pkill', ['/usr/bin/pkill', '/bin/pkill']);
    if (!pkill) return false;
    const result = spawnSync(pkill, [`-${signal === 'SIGKILL' ? 'KILL' : 'TERM'}`, '-f', String(pattern)], { encoding: 'utf8', timeout: 5000 });
    return result.status === 0;
}

/** 在文件管理器里显示文件/目录；失败返回 {ok:false,message}。 */
function reveal(target) {
    const platform = process.platform;
    try {
        if (platform === 'darwin') {
            const opener = findBinary('open', ['/usr/bin/open']);
            if (!opener) return { ok: false, message: '找不到系统 open 命令' };
            const child = spawn(opener, ['-R', target], { stdio: 'ignore', detached: true });
            child.unref();
        } else if (platform === 'win32') {
            const child = spawn('explorer.exe', [`/select,${target}`], { stdio: 'ignore', detached: true });
            child.unref();
        } else {
            const opener = findBinary('xdg-open') || findBinary('gvfs-open');
            if (!opener) return { ok: false, message: '找不到 xdg-open，请手动打开目录' };
            const child = spawn(opener, [target], { stdio: 'ignore', detached: true });
            child.unref();
        }
        return { ok: true };
    } catch (error) {
        return { ok: false, message: String(error?.message ?? error) };
    }
}

/** 用系统默认应用打开文件。 */
function openWithDefaultApp(target) {
    const platform = process.platform;
    try {
        if (platform === 'darwin') {
            const opener = findBinary('open', ['/usr/bin/open']);
            if (!opener) return { ok: false, message: '找不到系统 open 命令' };
            const child = spawn(opener, [target], { stdio: 'ignore', detached: true });
            child.unref();
        } else if (platform === 'win32') {
            const child = spawn('cmd.exe', ['/c', 'start', '', target], { stdio: 'ignore', detached: true });
            child.unref();
        } else {
            const opener = findBinary('xdg-open') || findBinary('gvfs-open');
            if (!opener) return { ok: false, message: '找不到 xdg-open' };
            const child = spawn(opener, [target], { stdio: 'ignore', detached: true });
            child.unref();
        }
        return { ok: true };
    } catch (error) {
        return { ok: false, message: String(error?.message ?? error) };
    }
}

function isCancelled(result) {
    return /\(-128\)|User canceled|用户已取消|canceled|cancelled/i.test(String(result?.stderr ?? ''));
}

/** 选一个目录：macOS AppleScript / Linux zenity|kdialog|yad / Windows PowerShell。 */
async function pickDirectory(options = {}) {
    if (dialogBusy) return { ok: false, code: 'busy', message: '已经有一个系统对话框开着，先处理它。' };
    const prompt = String(options.prompt ?? '选择题库根目录').replace(/["\r\n]/g, '');
    const start = typeof options.defaultLocation === 'string' && options.defaultLocation
        ? path.resolve(options.defaultLocation) : '';
    dialogBusy = true;
    try {
        if (process.platform === 'darwin') {
            const osa = findBinary('osascript', ['/usr/bin/osascript']);
            if (!osa) return { ok: false, code: 'unsupported', message: '这台机器没有 osascript，请手动输入路径。' };
            const lines = ['tell application "Finder" to activate'];
            if (start) {
                lines.push(`set startFolder to POSIX file "${start}" as alias`);
                lines.push(`POSIX path of (choose folder with prompt "${prompt}" default location startFolder)`);
            } else {
                lines.push(`POSIX path of (choose folder with prompt "${prompt}")`);
            }
            const args = [];
            for (const line of lines) args.push('-e', line);
            const result = await run(osa, args);
            if (result.code === 0 && result.stdout.trim()) return { ok: true, path: result.stdout.trim() };
            if (isCancelled(result)) return { ok: false, code: 'cancelled', message: '已取消。' };
            return { ok: false, code: 'dialog-failed', message: String(result.stderr).trim().split('\n').slice(-1)[0] || '系统对话框出错。' };
        }
        if (process.platform === 'win32') {
            const script = [
                'Add-Type -AssemblyName System.Windows.Forms',
                '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
                `$d.Description = "${prompt}"`,
                '$d.ShowNewFolderButton = $true',
                start ? `$d.SelectedPath = "${start}"` : '',
                'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }'
            ].filter(Boolean).join('\n');
            const result = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
            if (result.code === 0 && result.stdout.trim()) return { ok: true, path: result.stdout.trim().split(/\r?\n/)[0] };
            return { ok: false, code: 'cancelled', message: '已取消或对话框不可用，请手动输入路径。' };
        }
        const zenity = findBinary('zenity');
        const kdialog = findBinary('kdialog');
        const yad = findBinary('yad');
        if (zenity) {
            const args = ['--directory', '--title', prompt, '--exists=true'];
            if (start) args.push('--filename', start);
            const result = await run(zenity, args);
            if (result.code === 0 && result.stdout.trim()) return { ok: true, path: result.stdout.trim() };
            return { ok: false, code: 'cancelled', message: '已取消，请手动输入路径。' };
        }
        if (kdialog) {
            const result = await run(kdialog, ['--getexistingdirectory', start || '.', prompt]);
            if (result.code === 0 && result.stdout.trim()) return { ok: true, path: result.stdout.trim() };
            return { ok: false, code: 'cancelled', message: '已取消，请手动输入路径。' };
        }
        if (yad) {
            const result = await run(yad, ['--directory', '--title', prompt]);
            if (result.code === 0 && result.stdout.trim()) return { ok: true, path: result.stdout.trim() };
            return { ok: false, code: 'cancelled', message: '已取消，请手动输入路径。' };
        }
        return { ok: false, code: 'unsupported', message: '这台 Linux 机器没装 zenity/kdialog/yad，请手动输入路径。' };
    } finally {
        dialogBusy = false;
    }
}

/**
 * Python 解释器：统一的跨平台解析（P1-03 修复）。
 * 候选顺序沿用历史行为（环境变量 → 随包 Python → Homebrew → /usr/local → /usr/bin），
 * 但最终兜底按平台区分：Windows 的可执行文件名是 `python`（不是 `python3`），
 * 并用 PATH 探测补齐自定义安装场景，避免 5 处调用点各自写死 `python3`。
 */
function pythonBin() {
    const candidates = [
        process.env.PHYSICS_PYTHON,
        path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'bin', 'python3'),
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/usr/bin/python3'
    ].filter(Boolean);
    const found = candidates.find((file) => fs.existsSync(file));
    if (found) return found;
    const fromPath = findBinary(process.platform === 'win32' ? 'python' : 'python3');
    if (fromPath) return fromPath;
    return process.platform === 'win32' ? 'python' : 'python3';
}

/**
 * 项目公共 Python 依赖（deps/python，由 scripts/deps-python.sh 维护）。
 * 不建模块级 venv；需要第三方包的模块通过 pythonBinWith 做能力探测拿到可用解释器。
 */
const DEPS_PYTHON_BIN = process.platform === 'win32'
    ? path.resolve(__dirname, '..', 'deps', 'python', 'Scripts', 'python.exe')
    : path.resolve(__dirname, '..', 'deps', 'python', 'bin', 'python3');

const pythonWithCache = new Map();
/**
 * 找第一个能 import 指定模块的 Python（带缓存：只缓存成功结果，安装完成后可重新探测）。
 * 候选优先级：PHYSICS_PYTHON → 项目公共依赖 deps/python → WorkBuddy 公共环境 →
 * dsh Python → Homebrew/Linux 常见路径 → PATH。
 */
function pythonBinWith(modules) {
    const list = Array.isArray(modules) ? modules : [modules];
    const key = list.join(',');
    const cached = pythonWithCache.get(key);
    if (cached) return cached;
    const candidates = Array.from(new Set([
        process.env.PHYSICS_PYTHON,
        DEPS_PYTHON_BIN,
        path.join((process.env.HOME || process.env.USERPROFILE || ''), '.workbuddy', 'binaries', 'python', 'envs', 'default', 'bin', 'python3'),
        path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'bin', 'python3'),
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/usr/bin/python3',
        findBinary(process.platform === 'win32' ? 'python' : 'python3')
    ].filter(Boolean)));
    for (const bin of candidates) {
        try {
            const result = spawnSync(bin, ['-c', `import ${list.join(', ')}`], { stdio: 'ignore', timeout: 8000 });
            if (result.status === 0) {
                pythonWithCache.set(key, bin);
                return bin;
            }
        } catch { /* 试下一个候选 */ }
    }
    return null;
}

function platformInfo() {
    return {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        dialog: process.platform === 'darwin' ? 'osascript'
            : process.platform === 'win32' ? 'powershell'
                : (findBinary('zenity') || findBinary('kdialog') || findBinary('yad') || 'manual')
    };
}

module.exports = {
    DIALOG_TIMEOUT_MS,
    findBinary,
    pythonBin,
    pythonBinWith,
    run,
    kill,
    killByPattern,
    reveal,
    openWithDefaultApp,
    pickDirectory,
    platformInfo
};
