import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, redactConfig, resolveConfigFile, V4_VERSION, CONFIG_SPEC } from '../../../runtime/v4/config/load.mjs';

function tmpDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function iso(dir, extra = {}) {
    return { HOME: dir, USERPROFILE: dir, ...extra };
}

function writeConfig(dir, value, mode = 0o600) {
    const file = path.join(dir, 'config.local.json');
    fs.writeFileSync(file, JSON.stringify(value), { mode });
    return file;
}

test('默认值：host/port/stateDir 派生', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    const { config, meta } = loadConfig({ env: iso(dir, { PB_DATA_ROOT: dataRoot }) });
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, 8799);
    assert.equal(config.stateDir, path.join(dataRoot, '.v4'));
    assert.equal(config.exportConcurrency, 2);
    assert.equal(meta.sources.dataRoot, 'env');
    assert.equal(meta.sources.port, 'default');
    assert.equal(meta.errors.length, 0);
    assert.equal(meta.version, V4_VERSION);
});

test('优先级：环境变量 > 配置文件 > 默认值', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    const file = writeConfig(dir, { dataRoot, port: 18001, host: '0.0.0.0', logLevel: 'debug' });
    const { config, meta } = loadConfig({ env: iso(dir, { PB_CONFIG: file, PB_PORT: '18002' }) });
    assert.equal(config.port, 18002, 'env 覆盖 file');
    assert.equal(config.host, '0.0.0.0', 'file 覆盖 default');
    assert.equal(config.logLevel, 'debug');
    assert.equal(meta.sources.port, 'env');
    assert.equal(meta.sources.host, 'file');
    assert.equal(meta.configFile, file);
});

test('缺 dataRoot 记录错误而不抛异常', () => {
    const dir = tmpDir('v4cfg-');
    const { meta } = loadConfig({ env: iso(dir, {}) });
    assert.ok(meta.errors.some((message) => message.includes('dataRoot')));
});

test('非法端口/并发值记入 errors 并回退默认', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    const { config, meta } = loadConfig({ env: iso(dir, { PB_DATA_ROOT: dataRoot, PB_PORT: 'abc', PB_EXPORT_CONCURRENCY: '9' }) });
    assert.equal(config.port, 8799);
    assert.equal(config.exportConcurrency, 2);
    assert.ok(meta.errors.some((message) => message.includes('port')));
    assert.ok(meta.errors.some((message) => message.includes('exportConcurrency')));
});

test('devGuard 命中生产根时抛 ERR_DEV_GUARD', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    assert.throws(
        () => loadConfig({ env: iso(dir, { PB_DATA_ROOT: dataRoot, PB_PROD_DATA_ROOT: dataRoot, PB_V4_DEV_GUARD: 'on' }) }),
        (error) => error.code === 'ERR_DEV_GUARD'
    );
});

test('devGuard 关闭时即使同路径也不抛', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    assert.doesNotThrow(() => loadConfig({ env: iso(dir, { PB_DATA_ROOT: dataRoot, PB_PROD_DATA_ROOT: dataRoot }) }));
});

test('配置文件权限过宽给 warning（不报错）', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    const file = writeConfig(dir, { dataRoot }, 0o644);
    const { meta } = loadConfig({ env: iso(dir, { PB_CONFIG: file }) });
    assert.ok(meta.warnings.some((message) => message.includes('权限过宽')));
    assert.equal(meta.errors.length, 0);
});

test('PB_CONFIG 指向不存在的文件 → errors', () => {
    const dir = tmpDir('v4cfg-');
    const { meta } = loadConfig({ env: iso(dir, { PB_CONFIG: path.join(dir, 'missing.json') }) });
    assert.ok(meta.errors.some((message) => message.includes('不存在')));
});

test('resolveConfigFile：PB_CONFIG 优先', () => {
    const dir = tmpDir('v4cfg-');
    const file = writeConfig(dir, {});
    const found = resolveConfigFile({ PB_CONFIG: file, HOME: dir });
    assert.equal(found.file, file);
    assert.equal(found.explicit, true);
});

test('redactConfig 不泄露 apiKey 原文', () => {
    const dir = tmpDir('v4cfg-');
    const dataRoot = path.join(dir, 'bank');
    fs.mkdirSync(dataRoot);
    const { config } = loadConfig({ env: iso(dir, { PB_DATA_ROOT: dataRoot, PB_MODEL_API_KEY: 'sk-test-secret' }) });
    const safe = redactConfig(config);
    assert.equal(safe.model.apiKey, '***');
    assert.equal(safe.model.apiKeyConfigured, true);
    assert.ok(!JSON.stringify(safe).includes('sk-test-secret'));
});

test('CONFIG_SPEC 覆盖关键项且 apiKey 标记为敏感', () => {
    const byPath = new Map(CONFIG_SPEC.map((item) => [item.path, item]));
    for (const key of ['dataRoot', 'stateDir', 'host', 'port', 'devGuard', 'prodDataRoot', 'pythonBin', 'xelatexBin', 'gsBin', 'model.apiKey', 'exportConcurrency', 'logLevel', 'v4Enabled']) {
        assert.ok(byPath.has(key), `缺少配置项 ${key}`);
    }
    assert.equal(byPath.get('model.apiKey').secret, true);
});
