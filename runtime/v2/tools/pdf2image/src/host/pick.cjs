'use strict';

/**
 * 本机系统对话框：选 PDF、选导出目录、在访达里显示。
 *
 * 都是 macOS 自带的 `/usr/bin/osascript` 与 `/usr/bin/open`，没有额外依赖。
 * 走系统对话框的好处是：拿到的**永远是这个文件的真实路径**，于是「默认导出到
 * PDF 源文件夹」不用猜、也不用把文件复制到别处。
 */

const { spawn } = require('node:child_process');
const platformApi = require('../../../../../platform.cjs');

const { TOOLS } = require('./gs.cjs');

/** 系统对话框的默认超时（用户可能一直不点）。 */
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

/** 同一时刻只允许一个原生对话框（重复点「选择」不该弹一排窗口）。 */
let dialogBusy = false;

/**
 * 跑一段 AppleScript。
 * @param lines -e 后面的脚本行。
 * @param options.timeoutMs 超时。
 * @returns {Promise<{code: number, stdout: string, stderr: string}>} 结果。
 */
function runOsaScript(lines, options = {}) {
    return new Promise((resolve) => {
        if (TOOLS.osascript === null) {
            resolve({ code: -1, stdout: '', stderr: '这台机器上没有 osascript（不是 macOS？）' });
            return;
        }
        const args = [];
        for (const line of lines) args.push('-e', line);
        const child = spawn(TOOLS.osascript, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            } catch {
                /* 忽略 */
            }
        }, options.timeoutMs ?? DIALOG_TIMEOUT_MS);
        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });
        child.on('error', (error) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: String(error?.message ?? error) });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? -1, stdout, stderr });
        });
    });
}

/** 用户点了取消（AppleScript 的 -128）。 */
function isCancelled(result) {
    return /\(-128\)|User canceled|用户已取消/i.test(String(result?.stderr ?? ''));
}

/**
 * 通用：弹一个原生对话框。
 * @param script AppleScript 行数组。
 * @param options.prompt 提示语。
 * @returns {Promise<{ok: boolean, path?: string, code?: string, message?: string}>} 结果。
 */
async function withDialog(script, options = {}) {
    if (TOOLS.osascript === null) {
        return { ok: false, code: 'unsupported', message: '这台机器没有 osascript，请改用拖拽上传。' };
    }
    if (dialogBusy) {
        return { ok: false, code: 'busy', message: '已经有一个系统对话框开着，先处理它。' };
    }
    dialogBusy = true;
    try {
        const result = await runOsaScript(['tell application "Finder" to activate', ...script], options);
        if (result.code === 0) {
            const picked = result.stdout.trim();
            if (picked === '') return { ok: false, code: 'empty', message: '没有选到文件。' };
            return { ok: true, path: picked };
        }
        if (isCancelled(result)) return { ok: false, code: 'cancelled', message: '已取消。' };
        return {
            ok: false,
            code: 'dialog-failed',
            message: String(result.stderr ?? '').trim().split('\n').slice(-1)[0] || '系统对话框出错。'
        };
    } finally {
        dialogBusy = false;
    }
}

/**
 * 选一个 PDF。
 * @param options.prompt 提示语。
 * @returns {Promise<{ok: boolean, path?: string, code?: string, message?: string}>} 结果。
 */
function pickPdf(options = {}) {
    const prompt = (options.prompt ?? '选择要转成图片的 PDF').replace(/"/g, '');
    return withDialog([
        `POSIX path of (choose file with prompt "${prompt}" of type {"pdf", "com.adobe.pdf"})`
    ]);
}

/**
 * 选一个目录。
 * @param options.prompt 提示语。
 * @param options.defaultLocation 默认位置。
 * @returns {Promise<{ok: boolean, path?: string, code?: string, message?: string}>} 结果。
 */
function pickDirectory(options = {}) {
    return platformApi.pickDirectory(options);
}

/**
 * 在访达里显示某个文件（选中它）。
 * @param target 文件路径。
 * @returns {{ok: boolean, message?: string}} 结果。
 */
function reveal(target) { return platformApi.reveal(target); }

/**
 * 用系统默认应用打开某个文件。
 * @param target 文件路径。
 * @returns {{ok: boolean, message?: string}} 结果。
 */
function openWithDefaultApp(target) { return platformApi.openWithDefaultApp(target); }

module.exports = {
    pickPdf,
    pickDirectory,
    reveal,
    openWithDefaultApp,
    runOsaScript,
    isCancelled,
    DIALOG_TIMEOUT_MS
};
