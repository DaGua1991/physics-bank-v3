'use strict';

/**
 * 子进程与工具链。
 *
 * 两件在 dsh-tikz-editor 里已经踩过坑的事，这里照原样搬过来：
 *   - 子进程自成进程组（`detached: true`），超时时 `process.kill(-pid)` 整组杀掉，
 *     绝不留孤儿 latex；
 *   - 输出全量累积后再返回，调用方自己解析（xelatex 的错误行、gs 的告警）。
 *
 * 另外加了一条本题库特有的约束：**编译串行化**。同一时刻只允许一个 xelatex 在跑，
 * 否则两个面板同时预览会互相抢 CPU，`_preview/` 下的中间文件也可能打架。
 */

const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

/** 兜底超时。 */
const DEFAULT_TIMEOUT_MS = 20000;

/** 当前活着的子进程（退出兜底时整组杀掉）。 */
const ACTIVE = new Set();

/**
 * 找可执行文件：先看固定位置，再退回 PATH。
 * @param name 可执行文件名。
 * @param candidates 额外的候选绝对路径。
 * @returns {string|null} 找到的路径。
 */
function findBinary(name, candidates = []) {
    for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) return candidate;
    }
    /**
     * 跨平台找 PATH 里的可执行文件。
     *
     * ⚠️ Windows 上**没有 `/usr/bin/env`**：早先写死 `env which` 会让 `xelatex` / `gs`
     * 在 Windows 上永远找不到（表现为"缺少编译工具"，但机器上明明装了）。
     * 所以：Windows 用 `where`（自带），其余用 `env which`；Windows 还要补 `.exe` 等后缀
     * （`where xelatex` 能找到，但保险起见把 `xelatex.exe` 也试一遍）。
     */
    const names = process.platform === 'win32' ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
    for (const probe of names) {
        const which = process.platform === 'win32'
            ? spawnSync('where', [probe], { encoding: 'utf8' })
            : spawnSync('/usr/bin/env', ['which', probe], { encoding: 'utf8' });
        if (which.status === 0) {
            // `where` 可能返回多行，取第一行；Windows 路径可能带 
            const found = String(which.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')[0];
            if (found !== undefined) return found;
        }
    }
    return null;
}

/**
 * 本机工具链。延迟到首次使用时解析，避免模块加载期就去 spawn `which`。
 */
let toolsCache = null;

/** @returns {{xelatex: string|null, gs: string|null}} */
function tools() {
    if (toolsCache === null) {
        const xelatexEnv = process.env.XELATEX;
        const gsEnv = process.env.GS_BIN;
        toolsCache = {
            // Windows 安装路径不固定：显式 XELATEX 优先，PATH 兜底。
            xelatex: xelatexEnv && fs.existsSync(xelatexEnv)
                ? xelatexEnv
                : findBinary('xelatex', ['/Library/TeX/texbin/xelatex']),
            // pdftoppm 在本机不存在（未装 poppler），栅格化一律走 Ghostscript。
            /**
             * Ghostscript：**Windows 上的可执行文件叫 `gswin64c` / `gswin32c`**，
             * 光找 `gs` 会找不到（表现为"缺 gs"，机器上其实装了）。
             */
            gs: gsEnv && fs.existsSync(gsEnv)
                ? gsEnv
                : findBinary('gs', ['/usr/local/bin/gs', '/opt/homebrew/bin/gs'])
                    ?? findBinary('gswin64c', ['C:/Program Files/gs/gs10.05.1/bin/gswin64c.exe'])
                    ?? findBinary('gswin32c')
        };
    }
    return toolsCache;
}

/**
 * 工具链体检结果（面板顶栏与测试都用它）。
 * @returns {{xelatex: string|null, gs: string|null, ok: boolean, missing: string[]}}
 */
function toolchain() {
    const resolved = tools();
    const missing = [];
    if (resolved.xelatex === null) missing.push('xelatex');
    if (resolved.gs === null) missing.push('gs');
    return { xelatex: resolved.xelatex, gs: resolved.gs, ok: missing.length === 0, missing };
}

/**
 * 跑一个子进程，带硬超时与「杀整个进程组」。
 * @param command 可执行文件路径。
 * @param args 参数数组。
 * @param options.cwd 工作目录。
 * @param options.timeoutMs 超时毫秒。
 * @param options.env 额外环境变量。
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, timedOut: boolean}>}
 */
function run(command, args, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, {
                cwd: options.cwd,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: true, // 自成进程组，超时时可以整组杀掉
                env: options.env === undefined ? process.env : { ...process.env, ...options.env }
            });
        } catch (error) {
            resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error), timedOut: false });
            return;
        }

        ACTIVE.add(child);

        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;

        const killGroup = (signal) => {
            try {
                process.kill(-child.pid, signal);
            } catch {
                try {
                    child.kill(signal);
                } catch {
                    /* 已经退出 */
                }
            }
        };

        const timer = setTimeout(() => {
            timedOut = true;
            killGroup('SIGKILL');
        }, timeoutMs);

        child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

        const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            ACTIVE.delete(child);
            resolve({ code, stdout, stderr, timedOut });
        };

        child.on('error', (error) => {
            stderr += String(error?.message ?? error);
            finish(-1);
        });
        child.on('close', (code) => finish(code));
    });
}

/**
 * 杀掉所有还活着的子进程组（进程退出兜底）。
 * @param signal 信号名。
 */
function killAllSync(signal = 'SIGKILL') {
    for (const child of Array.from(ACTIVE)) {
        try {
            process.kill(-child.pid, signal);
        } catch {
            try {
                child.kill(signal);
            } catch {
                /* 已经退出 */
            }
        }
        ACTIVE.delete(child);
    }
}

/**
 * 串行队列：同一时刻只让一个任务在跑，前一个失败不影响后一个。
 *
 * 用途是编译：xelatex 是重活，两个面板同时敲字不该起两个进程。
 */
class SerialQueue {
    constructor() {
        this.tail = Promise.resolve();
        this.pending = 0;
    }

    /**
     * 排一个任务。
     * @param task () => Promise<T>
     * @returns {Promise<T>} 任务自己的结果。
     */
    run(task) {
        this.pending += 1;
        const next = this.tail.then(task, task);
        this.tail = next.then(
            () => { this.pending -= 1; },
            () => { this.pending -= 1; }
        );
        return next;
    }

    /** 队列里还没跑完的任务数（含正在跑的）。 */
    get size() {
        return this.pending;
    }
}

module.exports = {
    DEFAULT_TIMEOUT_MS,
    findBinary,
    tools,
    toolchain,
    run,
    killAllSync,
    SerialQueue
};
