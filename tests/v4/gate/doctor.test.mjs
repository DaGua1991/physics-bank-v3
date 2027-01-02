import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOCTOR = path.join(ROOT, 'scripts', 'v4-doctor.mjs');

test('doctor --json 在临时 DataRoot 上输出结构正确', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v4doc-'));
    const dataRoot = path.join(dir, 'data');
    fs.mkdirSync(dataRoot);
    const env = {
        ...process.env,
        PB_DATA_ROOT: dataRoot,
        PB_HOST: '127.0.0.1',
        PB_PORT: '18999',
        PB_V4_DEV_GUARD: 'off'
    };
    delete env.PB_CONFIG;
    delete env.PB_PROD_DATA_ROOT;
    delete env.PB_STATE_DIR;

    const result = spawnSync(process.execPath, [DOCTOR, '--json'], { env, encoding: 'utf8', timeout: 30000 });
    let parsed = null;
    try {
        parsed = JSON.parse(result.stdout);
    } catch {
        assert.fail(`doctor 输出不是 JSON：${result.stdout.slice(0, 200)} / stderr=${result.stderr.slice(0, 200)}`);
    }

    assert.equal(typeof parsed.ok, 'boolean');
    assert.ok(Array.isArray(parsed.checks));
    assert.ok(parsed.checks.length >= 12, '检查项不少于 12 项');
    for (const check of parsed.checks) {
        assert.ok(['ok', 'warn', 'fail'].includes(check.status), `非法状态：${check.id}`);
        assert.equal(typeof check.id, 'string');
        assert.equal(typeof check.detail, 'string');
    }
    const ids = new Set(parsed.checks.map((check) => check.id));
    for (const id of ['node', 'config', 'dataRoot', 'stateDir', 'disk', 'port', 'python', 'xelatex', 'gs', 'hardcode', 'git', 'v4']) {
        assert.ok(ids.has(id), `缺少检查项 ${id}`);
    }
    // 临时目录可写 + 配置有效 → 不得有 fail 项
    assert.equal(parsed.failed, 0, '临时环境不应出现 fail 项');
    assert.equal(result.status, 0);

    // 每个配置来源检查项都必须带 config 摘要，且不得泄露 apiKey
    const configCheck = parsed.checks.find((check) => check.id === 'config');
    assert.ok(configCheck.extra.config);
    assert.ok(!JSON.stringify(parsed).includes('sk-'));
});
