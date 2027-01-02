import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { applyToolchainEnv } from '../../../runtime/v4/config/toolchain-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function firstExisting(candidates) {
    return candidates.find((file) => fs.existsSync(file)) || '';
}

const REAL_PYTHON = firstExisting(['/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3']);
const REAL_XELATEX = firstExisting(['/Library/TeX/texbin/xelatex', '/usr/local/bin/xelatex', '/opt/homebrew/bin/xelatex']);
const REAL_GS = firstExisting(['/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/usr/bin/gs']);

test('applyToolchainEnv：config 有值且 env 未设 → 注入 XELATEX/GS_BIN/PHYSICS_PYTHON', () => {
    const env = {};
    const applied = applyToolchainEnv({ xelatexBin: '/x/xelatex', gsBin: '/x/gs', pythonBin: '/x/python3' }, env);
    assert.deepEqual(applied, ['XELATEX', 'GS_BIN', 'PHYSICS_PYTHON']);
    assert.equal(env.XELATEX, '/x/xelatex');
    assert.equal(env.GS_BIN, '/x/gs');
    assert.equal(env.PHYSICS_PYTHON, '/x/python3');
});

test('applyToolchainEnv：已显式设置的 env 不被覆盖；缺省/空值跳过', () => {
    const env = { XELATEX: '/already/xelatex' };
    const applied = applyToolchainEnv({ xelatexBin: '/cfg/xelatex', gsBin: '/cfg/gs', pythonBin: '' }, env);
    assert.deepEqual(applied, ['GS_BIN']);
    assert.equal(env.XELATEX, '/already/xelatex', 'env 优先于 config');
    assert.equal(env.GS_BIN, '/cfg/gs');
    assert.equal('PHYSICS_PYTHON' in env, false, '空配置不注入');

    const noop = applyToolchainEnv({}, {});
    assert.deepEqual(noop, []);
    const trimmed = applyToolchainEnv({ gsBin: '  /a/gs  ' }, {});
    assert.equal(trimmed.length, 1);
});

test('doctor：config 的 xelatexBin/gsBin/pythonBin 被采用并标注（来自配置）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-toolcfg-'));
    try {
        assert.ok(REAL_PYTHON && REAL_XELATEX && REAL_GS, '本机需具备 python3/xelatex/gs 才能断言来源标注');
        const cfgFile = path.join(tmp, 'config.local.json');
        fs.writeFileSync(cfgFile, JSON.stringify({
            dataRoot: tmp,
            stateDir: path.join(tmp, 'state'),
            host: '127.0.0.1',
            port: 17899,
            xelatexBin: REAL_XELATEX,
            gsBin: REAL_GS,
            pythonBin: REAL_PYTHON
        }), { mode: 0o600 });
        const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/v4-doctor.mjs'), '--json'], {
            env: { ...process.env, PB_CONFIG: cfgFile },
            encoding: 'utf8'
        });
        const report = JSON.parse(out);
        const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
        assert.match(byId.xelatex.detail, /来自配置 xelatexBin/, 'xelatex 来源标注');
        assert.ok(byId.xelatex.detail.includes(REAL_XELATEX));
        assert.match(byId.gs.detail, /来自配置 gsBin/);
        assert.match(byId.python.detail, /来自配置 pythonBin/);
        assert.ok(byId.python.detail.includes(REAL_PYTHON));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('doctor：配置了无效的 xelatexBin → 该项 warn 且显示配置路径（可诊断）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-toolcfg-bad-'));
    try {
        const cfgFile = path.join(tmp, 'config.local.json');
        const bogus = path.join(tmp, 'no-such-xelatex');
        fs.writeFileSync(cfgFile, JSON.stringify({
            dataRoot: tmp,
            stateDir: path.join(tmp, 'state'),
            host: '127.0.0.1',
            port: 17898,
            xelatexBin: bogus
        }), { mode: 0o600 });
        const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/v4-doctor.mjs'), '--json'], {
            env: { ...process.env, PB_CONFIG: cfgFile },
            encoding: 'utf8'
        });
        const report = JSON.parse(out);
        const xelatex = report.checks.find((c) => c.id === 'xelatex');
        assert.equal(xelatex.status, 'warn', '无效路径不应当作 ok');
        assert.ok(xelatex.detail.includes(bogus), '显示配置路径便于排查');
        assert.match(xelatex.detail, /来自配置 xelatexBin/);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
