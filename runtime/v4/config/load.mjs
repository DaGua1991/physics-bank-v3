/**
 * v4 配置加载（单一来源）。
 * 优先级：显式环境变量 > config.local.json > 默认值。
 * 约束：本文件是 v4 目录下唯一允许调用 os.homedir() 的模块（见 scripts/check-no-hardcode.mjs 白名单）。
 * 副作用：无。不写 process.env，不建目录，不读题库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const V4_VERSION = '4.0.0-rc.3';

const CONFIG_FILE_NAME = 'config.local.json';

/** 配置项表：path 为输出对象点路径；env 为环境变量名；type 决定解析；secret 决定脱敏。 */
const SPEC = [
    { path: 'dataRoot', env: 'PB_DATA_ROOT', type: 'path' },
    { path: 'stateDir', env: 'PB_STATE_DIR', type: 'path' },
    { path: 'host', env: 'PB_HOST', type: 'string', def: '127.0.0.1' },
    { path: 'port', env: 'PB_PORT', type: 'int', def: 8799, min: 1, max: 65535 },
    { path: 'devGuard', env: 'PB_V4_DEV_GUARD', type: 'bool', def: false },
    { path: 'prodDataRoot', env: 'PB_PROD_DATA_ROOT', type: 'path' },
    { path: 'pythonBin', env: 'PB_PYTHON', type: 'path', def: '' },
    { path: 'xelatexBin', env: 'PB_XELATEX', type: 'path', def: '' },
    { path: 'gsBin', env: 'PB_GS', type: 'path', def: '' },
    { path: 'model.baseUrl', env: 'PB_MODEL_BASE_URL', type: 'string', def: '' },
    { path: 'model.apiKey', env: 'PB_MODEL_API_KEY', type: 'string', def: '', secret: true },
    { path: 'model.model', env: 'PB_MODEL', type: 'string', def: '' },
    { path: 'exportConcurrency', env: 'PB_EXPORT_CONCURRENCY', type: 'int', def: 2, min: 1, max: 5 },
    { path: 'logLevel', env: 'PB_LOG_LEVEL', type: 'enum', def: 'info', values: ['debug', 'info', 'warn', 'error'] },
    { path: 'v4Enabled', env: 'PB_V4', type: 'bool', def: false }
];

function expandHome(value) {
    if (value === '~') return os.homedir();
    if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
    return value;
}

function getAt(target, dotted) {
    return dotted.split('.').reduce((acc, key) => (acc === undefined || acc === null ? undefined : acc[key]), target);
}

function setAt(target, dotted, value) {
    const keys = dotted.split('.');
    const last = keys.pop();
    let cursor = target;
    for (const key of keys) {
        if (typeof cursor[key] !== 'object' || cursor[key] === null) cursor[key] = {};
        cursor = cursor[key];
    }
    cursor[last] = value;
}

function parseBool(raw) {
    const text = String(raw).trim().toLowerCase();
    if (['1', 'true', 'on', 'yes'].includes(text)) return true;
    if (['0', 'false', 'off', 'no', ''].includes(text)) return false;
    return null;
}

function coerce(spec, raw, source, errors) {
    if (spec.type === 'string' || spec.type === 'path') {
        let text = String(raw);
        if (spec.type === 'path') text = path.resolve(expandHome(text));
        return text;
    }
    if (spec.type === 'bool') {
        if (typeof raw === 'boolean') return raw;
        const parsed = parseBool(raw);
        if (parsed === null) errors.push(`${source} 的 ${spec.path} 不是合法布尔值：${String(raw)}`);
        return parsed === null ? undefined : parsed;
    }
    if (spec.type === 'int') {
        const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
        if (!Number.isFinite(num) || !Number.isInteger(num)) {
            errors.push(`${source} 的 ${spec.path} 不是整数：${String(raw)}`);
            return undefined;
        }
        if ((spec.min !== undefined && num < spec.min) || (spec.max !== undefined && num > spec.max)) {
            errors.push(`${source} 的 ${spec.path}=${num} 超出范围 ${spec.min}–${spec.max}`);
            return undefined;
        }
        return num;
    }
    if (spec.type === 'enum') {
        const text = String(raw);
        if (!spec.values.includes(text)) {
            errors.push(`${source} 的 ${spec.path}=${text} 不在枚举 ${spec.values.join('/')} 内`);
            return undefined;
        }
        return text;
    }
    return raw;
}

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 配置文件路径：PB_CONFIG 优先；否则依次探测 <dataRoot>/.v4/ 与 ~/.physics-bank-v4/。 */
export function resolveConfigFile(env = process.env) {
    if (env.PB_CONFIG) return { file: path.resolve(expandHome(String(env.PB_CONFIG))), explicit: true };
    const candidates = [];
    if (env.PB_DATA_ROOT) {
        candidates.push(path.join(path.resolve(expandHome(String(env.PB_DATA_ROOT))), '.v4', CONFIG_FILE_NAME));
    }
    // 默认配置目录跟随 HOME（便于测试隔离与多用户环境）；无 HOME 时回退 os.homedir()
    const home = env.HOME || env.USERPROFILE || os.homedir();
    candidates.push(path.join(home, '.physics-bank-v4', CONFIG_FILE_NAME));
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return { file: candidate, explicit: false };
    }
    return { file: null, explicit: false };
}

function readConfigFile(env, meta) {
    const { file, explicit } = resolveConfigFile(env);
    meta.configFile = file;
    if (!file) return {};
    let stat;
    try {
        stat = fs.statSync(file);
    } catch (error) {
        if (explicit) meta.errors.push(`PB_CONFIG 指向的配置文件不存在：${file}`);
        return {};
    }
    if ((stat.mode & 0o077) !== 0) {
        meta.warnings.push(`配置文件权限过宽（建议 0600）：${file}`);
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!isPlainObject(parsed)) {
            meta.errors.push(`配置文件顶层必须是对象：${file}`);
            return {};
        }
        return parsed;
    } catch (error) {
        meta.errors.push(`配置文件解析失败（${file}）：${String(error?.message ?? error)}`);
        return {};
    }
}

function deepFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    return value;
}

function samePath(left, right) {
    const normalize = (p) => {
        const resolved = path.resolve(p);
        try {
            return fs.realpathSync(resolved);
        } catch {
            return resolved;
        }
    };
    return normalize(left) === normalize(right);
}

/**
 * 加载配置并返回 { config, meta }。
 * meta.sources[path] = 'env' | 'file' | 'default'；meta.errors 非空表示配置不完整/非法（由调用方决定是否致命）。
 * 仅在 devGuard 命中生产根时抛错（code=ERR_DEV_GUARD），其余一律记录在 meta。
 */
export function loadConfig(options = {}) {
    const env = options.env ?? process.env;
    const meta = { version: V4_VERSION, configFile: null, sources: {}, errors: [], warnings: [] };
    const fileValues = readConfigFile(env, meta);
    const config = { model: {} };

    for (const spec of SPEC) {
        const envRaw = env[spec.env];
        const hasEnv = envRaw !== undefined && envRaw !== null && String(envRaw) !== '';
        const fileRaw = getAt(fileValues, spec.path);
        const hasFile = fileRaw !== undefined && fileRaw !== null && String(fileRaw) !== '';

        let source = 'default';
        let value;
        if (hasEnv) {
            source = 'env';
            value = coerce(spec, envRaw, `环境变量 ${spec.env}`, meta.errors);
        } else if (hasFile) {
            source = 'file';
            value = coerce(spec, fileRaw, `配置文件 ${spec.path}`, meta.errors);
        } else if (spec.def !== undefined) {
            value = spec.def;
        }
        if (value === undefined) {
            if (source === 'default') {
                meta.sources[spec.path] = 'default';
                continue;
            }
            // 值非法：回退默认值（错误已记录，由 doctor 报 FAIL）
            if (spec.def !== undefined) setAt(config, spec.path, spec.def);
            meta.sources[spec.path] = source;
            continue;
        }
        meta.sources[spec.path] = source;
        setAt(config, spec.path, value);
    }

    // 派生值
    if (!config.dataRoot) {
        meta.errors.push('未配置 dataRoot：请通过 PB_DATA_ROOT 或 config.local.json 指定题库根目录');
    }
    if (!config.stateDir) {
        if (config.dataRoot) {
            config.stateDir = path.join(config.dataRoot, '.v4');
            meta.sources.stateDir = 'default';
        } else {
            delete config.stateDir;
        }
    }
    if (config.stateDir) config.stateDir = path.resolve(config.stateDir);

    // 开发隔离守卫
    if (config.devGuard && config.dataRoot && config.prodDataRoot && samePath(config.dataRoot, config.prodDataRoot)) {
        const error = new Error(`开发隔离守卫命中：dataRoot 指向生产题库根（${config.dataRoot}），拒绝启动`);
        error.code = 'ERR_DEV_GUARD';
        throw error;
    }

    return { config: deepFreeze(config), meta };
}

/** 脱敏视图：用于日志与诊断输出（apiKey 只保留"是否已配置"）。 */
export function redactConfig(config) {
    const copy = JSON.parse(JSON.stringify(config ?? {}));
    const apiKey = copy?.model?.apiKey;
    if (copy?.model) {
        copy.model.apiKey = apiKey ? '***' : '';
        copy.model.apiKeyConfigured = Boolean(apiKey);
    }
    return copy;
}

export const CONFIG_SPEC = SPEC.map(({ path: dotted, env, type, def, secret }) => ({ path: dotted, env, type, def, secret: Boolean(secret) }));
