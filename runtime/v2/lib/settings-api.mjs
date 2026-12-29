/**
 * 题库根目录配置 API（2026-12-03）。
 *
 * - GET  /settings/setup-status  首启向导用：needsSetup / suggest / 校验结果
 * - GET  /settings/bank-root     设置页用：当前路径 / 题目数
 * - POST /settings/bank-root     校验后写入 settings.json + 热切换 v1 config/env
 * - POST /settings/browse        跨平台系统目录对话框（失败时前端回退手输）
 * - GET  /settings/platform      诊断信息（平台 / 对话框类型）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import { readJsonBody } from './http-body.mjs';

const PREFIX = '/physics-bank-v2/settings';
const json = (res, status, value) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};

async function readBody(req) {
    return readJsonBody(req, { limit: 1024 * 1024 });
}

function isLoopback(req) {
    const address = String(req?.socket?.remoteAddress ?? '');
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** 统计 bank/ 下含 meta.yml 的题目目录数。 */
function countItems(root) {
    try {
        const bank = path.join(root, 'bank');
        return fs.readdirSync(bank, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(bank, entry.name, 'meta.yml')))
            .length;
    } catch {
        return 0;
    }
}

/**
 * 严格校验题库根。返回 {ok, root?, reason?, count?}。
 * 校验顺序刻意从"最便宜"到"最贵"，错误信息要能直接给老师看。
 */
function validateBankRoot(value, options = {}) {
    const raw = String(value ?? '').trim();
    if (raw === '') return { ok: false, reason: '请先填写题库根目录，或点「浏览…」选择。' };
    if (!path.isAbsolute(configStore.expandHome(raw))) {
        return { ok: false, reason: process.platform === 'win32'
            ? '请填 Windows 绝对路径（例如 C:\\Users\\你的名字\\Documents\\物理题库\\physics-bank）。'
            : '请填本机绝对路径（例如 /Users/你的名字/Documents/物理题库/physics-bank）。' };
    }
    const root = path.resolve(configStore.expandHome(raw));
    if (root.split(path.sep).includes('..')) return { ok: false, reason: '路径不能包含 .. 跳转。' };
    if (fs.existsSync(root)) {
        try {
            if (fs.lstatSync(root).isSymbolicLink()) return { ok: false, reason: '请选真实目录，不要选符号链接。' };
        } catch { /* 下面会再检查 */ }
    }
    if (!fs.existsSync(root)) return { ok: false, reason: `目录不存在：${root}` };
    if (!fs.statSync(root).isDirectory()) return { ok: false, reason: '这不是一个目录。' };
    // 可读写检查：GET 状态只做无写入的 access；真正保存时才写临时探针（随即删掉）。
    try {
        fs.accessSync(root, fs.constants.R_OK | fs.constants.W_OK);
        if (options.probe) {
            const probe = path.join(root, `.pb3-probe-${process.pid}`);
            fs.writeFileSync(probe, 'ok');
            fs.unlinkSync(probe);
        }
    } catch (error) {
        return { ok: false, reason: `这个目录没有读写权限：${String(error?.message ?? error)}` };
    }
    if (!fs.existsSync(path.join(root, 'bank'))) {
        return { ok: false, reason: `找到目录，但里面没有 bank/ 子目录：${root}` };
    }
    const count = countItems(root);
    if (count === 0) return { ok: false, reason: 'bank/ 下没有找到任何含 meta.yml 的题目目录，可能选错了文件夹。' };
    // 防止把程序目录当题库
    const runtimeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const relative = path.relative(runtimeRoot, root);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
        return { ok: false, reason: '题库目录不能和程序目录重合，请把题库放到别处。' };
    }
    return { ok: true, root, count };
}

function statusPayload(ctx) {
    const status = configStore.setupStatus();
    const root = status.bankRoot || status.suggest;
    const check = validateBankRoot(root, { probe: false });
    return {
        ok: true,
        needsSetup: status.needsSetup,
        configured: status.configured,
        envOverride: status.envOverride,
        bankRoot: status.bankRoot,
        suggest: status.suggest,
        settingsFile: status.settingsFile,
        valid: check.ok,
        reason: check.reason || '',
        count: check.count ?? 0,
        runtimeBankRoot: ctx?.config?.bankRoot ?? status.bankRoot
    };
}

export function registerSettingsApi(ctx) {
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: PREFIX,
        // method 不指定：host 按单方法精确匹配；这里在 handler 内分派。
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                json(res, 403, { ok: false, error: '配置接口只允许本机调用' });
                return;
            }
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const rest = url.pathname.slice(PREFIX.length);
            const method = String(req.method || 'GET').toUpperCase();
            try {
                if (rest === '/setup-status' && method === 'GET') {
                    json(res, 200, statusPayload(ctx));
                    return;
                }
                if (rest === '/bank-root' && method === 'GET') {
                    json(res, 200, statusPayload(ctx));
                    return;
                }
                if (rest === '/bank-root' && method === 'POST') {
                    const body = await readBody(req);
                    const check = validateBankRoot(body?.bankRoot, { probe: true });
                    if (!check.ok) { json(res, 400, { ok: false, message: check.reason, ...check }); return; }
                    // 热切换：env + settings.json + v1 config 同一对象引用
                    const root = configStore.setBankRoot(check.root);
                    if (ctx?.config) ctx.config.bankRoot = root;
                    json(res, 200, {
                        ok: true,
                        bankRoot: root,
                        count: check.count,
                        runningTasksHint: '题库根目录已切换。正在运行的导出/判卷/预览任务仍使用旧目录，请等任务结束后重新发起。'
                    });
                    return;
                }
                if (rest === '/browse' && method === 'POST') {
                    const body = await readBody(req).catch(() => ({}));
                    const result = await platform.pickDirectory({
                        prompt: '选择题库根目录（里面要有 bank/ 子目录）',
                        defaultLocation: body?.defaultLocation || configStore.setupStatus().suggest
                    });
                    json(res, 200, result);
                    return;
                }
                if (rest === '/platform' && method === 'GET') {
                    json(res, 200, { ok: true, ...platform.platformInfo() });
                    return;
                }
                json(res, 404, { ok: false, error: `没有这个设置接口：${rest}` });
            } catch (error) {
                json(res, 500, { ok: false, error: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: settings-api');
}
