/**
 * 侧栏 / 工具箱的功能开关。
 *
 * 目标：页面和工具不再把“有哪些入口”写死在 HTML 里，而是由 features 接口下发。
 * 当前没有登录鉴权时，通过 header / query 的 user 标记做开发和联调；
 * 以后接入登录后，只需要把 resolveUser 换成真实的用户 id。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FEATURES_VERSION = 1;
export const KNOWN_SPACES = ['home', 'bank', 'papers', 'exams', 'manage', 'workbench', 'judge', 'trash', 'tools', 'settings'];
export const KNOWN_TOOLS = [
    'quick:docx', 'quick:columns', 'quick:format', 'pdf', 'quick:image', 'quick:ocr',
    'catalog-editor', 'jobs'
];

const DSH_HOME = process.env.DSH_HOME || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh');
export const FEATURES_FILE = path.join(DSH_HOME, 'physics-bank-v2', 'features.json');

function cleanId(value) {
    return String(value ?? '').trim().replace(/[^A-Za-z0-9_.:@-]/g, '').slice(0, 80);
}

export function resolveUser(req) {
    try {
        // CR-12：v4 守卫接入后以已认证用户为准（忽略可伪造的 header/query）
        const authed = req?.pb4?.user?.id;
        if (authed) return cleanId(authed) || 'default';
        const url = new URL(req?.url ?? '/', 'http://127.0.0.1');
        return cleanId(req?.headers?.['x-physics-user'] || url.searchParams.get('user') || 'default') || 'default';
    } catch {
        return 'default';
    }
}

function readConfig() {
    try {
        const raw = JSON.parse(fs.readFileSync(FEATURES_FILE, 'utf8'));
        return raw && typeof raw === 'object' ? raw : {};
    } catch {
        return {};
    }
}

function pickList(value, known) {
    if (value === undefined || value === null) return null;
    if (value === '*' || value === true) return [...known];
    if (!Array.isArray(value)) return [];
    const allowed = new Set(value.map((item) => String(item)));
    return known.filter((item) => allowed.has(item));
}

/**
 * @returns {{ok:true,user:string,spaces:string[],tools:string[],source:string,version:number}}
 */
export function featuresForUser(userId) {
    const user = cleanId(userId) || 'default';
    const config = readConfig();
    const defaults = config.default && typeof config.default === 'object' ? config.default : {};
    const users = config.users && typeof config.users === 'object' ? config.users : {};
    const profile = users[user] && typeof users[user] === 'object' ? users[user] : defaults;
    const spaces = pickList(profile.spaces, KNOWN_SPACES) ?? [...KNOWN_SPACES];
    const tools = pickList(profile.tools, KNOWN_TOOLS) ?? [...KNOWN_TOOLS];
    return {
        ok: true,
        user,
        spaces,
        tools,
        source: users[user] ? 'user' : (Object.keys(defaults).length > 0 ? 'default' : 'all'),
        version: FEATURES_VERSION
    };
}
