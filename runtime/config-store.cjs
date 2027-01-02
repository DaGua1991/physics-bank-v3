'use strict';

/**
 * 物理题库 v3 · 单一配置源。
 *
 * 设计要点（2026-12-03 大瓜老师裁决）：
 *   1. 配置落点固定为 <状态目录>/settings.json，状态目录默认 ~/.physics-bank-v3，
 *      可用 PB3_STATE_DIR 覆盖（测试隔离）。
 *   2. 题库根优先级：PHYSICS_BANK_ROOT 环境变量 > settings.json > 内置建议值。
 *      内置建议值**只作为首次启动向导的预填**，不作为已配置状态。
 *   3. 未配置时 resolveBankRoot() 返回空串；startServer 用 suggestion 作临时占位，
 *      前端强制向导拦截所有操作，用户保存后才真正生效。
 *   4. 全仓库只允许这里出现一次默认题库根字面量。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SETTINGS_VERSION = 1;
/** 进程启动时用户/脚本显式给的环境变量；热切换不得污染这个标记。 */
const BOOT_ENV_BANK_ROOT = process.env.PHYSICS_BANK_ROOT || '';

/** 展开 ~ / ~/xxx（Windows 上 (process.env.HOME || process.env.USERPROFILE || '') 同样正确）。 */
function expandHome(value) {
    if (typeof value !== 'string' || value === '') return value;
    if (value === '~') return (process.env.HOME || process.env.USERPROFILE || '');
    if (value.startsWith('~/') || value.startsWith('~\\')) return path.join((process.env.HOME || process.env.USERPROFILE || ''), value.slice(2));
    return value;
}

/** v4 配置快照（CR-03）：v4 启动时注入；未开 v4 时返回 null → 下面回退旧默认。 */
function v4ConfigSnapshot() {
    try {
        // 修复（M6 上线首启）：原为 '../v4/config/hook.cjs'（多跳一级到仓库根，require 恒失败被吞 → 快照恒 null，
        // v4 的 stateDir / suggest / configured 全部回退旧默认值）
        const hook = require('./v4/config/hook.cjs');
        return typeof hook.getConfig === 'function' ? hook.getConfig() : null;
    } catch {
        return null;
    }
}

function legacyHome(...parts) {
    return path.join((process.env.HOME || process.env.USERPROFILE || ''), ...parts);
}

function stateDir() {
    const custom = process.env.PB3_STATE_DIR;
    if (custom) return path.resolve(expandHome(custom));
    const cfg = v4ConfigSnapshot();
    if (cfg && cfg.stateDir) return path.resolve(cfg.stateDir);
    return path.resolve(legacyHome('.physics-bank-v3'));
}

function settingsFile() {
    return path.join(stateDir(), 'settings.json');
}

/** 内置建议值：只用于向导预填，不等于"已配置"。v4 模式取配置的 dataRoot。 */
function suggestedBankRoot() {
    const cfg = v4ConfigSnapshot();
    if (cfg && cfg.dataRoot) return path.resolve(cfg.dataRoot);
    return legacyHome('Documents', '物理题库', 'physics-bank');
}

function blankSettings() {
    return { version: SETTINGS_VERSION, bankRoot: '', configuredAt: '' };
}

function loadSettings() {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
        return {
            ...raw,
            version: SETTINGS_VERSION,
            bankRoot: typeof raw.bankRoot === 'string' ? raw.bankRoot : '',
            configuredAt: typeof raw.configuredAt === 'string' ? raw.configuredAt : ''
        };
    } catch {
        return blankSettings();
    }
}

/** 原子写：.tmp → rename，写前留 .bak。 */
function saveSettings(patch) {
    const dir = stateDir();
    fs.mkdirSync(dir, { recursive: true });
    const current = loadSettings();
    const next = { ...current, ...patch, version: SETTINGS_VERSION };
    const file = settingsFile();
    if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.bak`); } catch { /* 备份失败不阻断 */ }
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return next;
}

/** 当前生效的题库根；未配置返回空串（调用方决定是否用建议值占位）。 */
function resolveBankRoot() {
    const envValue = process.env.PHYSICS_BANK_ROOT;
    if (envValue && String(envValue).trim()) return path.resolve(expandHome(String(envValue).trim()));
    const saved = loadSettings().bankRoot;
    if (saved && String(saved).trim()) return path.resolve(expandHome(String(saved).trim()));
    return '';
}

/** 配置状态（给首启向导用）。 */
function setupStatus() {
    const saved = loadSettings();
    const hasEnv = Boolean(BOOT_ENV_BANK_ROOT);
    // 修复（M6 上线首启）：v4 模式下题库根由 config.local.json 的 dataRoot 决定，
    // 而 server.cjs 是在本模块加载之后才把 dataRoot 注入 PHYSICS_BANK_ROOT 的，
    // BOOT_ENV_BANK_ROOT 快照仍为空 → 首启向导会误判 needsSetup 并锁死界面。
    // 这里把 v4 配置里的 dataRoot 视为"已配置"（v3 模式 v4ConfigSnapshot() 恒为 null，行为不变）。
    const v4 = v4ConfigSnapshot();
    const v4Root = v4 && typeof v4.dataRoot === 'string' ? v4.dataRoot.trim() : '';
    const v4Configured = v4Root !== '';
    const root = resolveBankRoot() || (v4Configured ? path.resolve(expandHome(v4Root)) : '');
    return {
        needsSetup: !hasEnv && !saved.bankRoot && !v4Configured,
        configured: Boolean(saved.bankRoot) || v4Configured,
        envOverride: hasEnv,
        bankRoot: root,
        suggest: suggestedBankRoot(),
        stateDir: stateDir(),
        settingsFile: settingsFile(),
        configuredAt: saved.configuredAt
    };
}

/**
 * 热切换：只写配置文件（+ 启动时确有环境变量覆盖时才同步它），
 * v1 config.bankRoot 由 settings-api 另行 mutate。
 * ⚠️ 不要再无条件写 process.env：那会让 setupStatus 误判"用户已配置"，
 * 且删掉 settings.json 后仍读旧库。
 */
function setBankRoot(root) {
    const normalized = path.resolve(expandHome(String(root)));
    if (BOOT_ENV_BANK_ROOT) process.env.PHYSICS_BANK_ROOT = normalized;
    saveSettings({ bankRoot: normalized, configuredAt: new Date().toISOString() });
    return normalized;
}

module.exports = {
    SETTINGS_VERSION,
    expandHome,
    stateDir,
    settingsFile,
    suggestedBankRoot,
    loadSettings,
    saveSettings,
    resolveBankRoot,
    setupStatus,
    setBankRoot
};
