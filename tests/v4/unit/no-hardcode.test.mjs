import test from 'node:test';
import assert from 'node:assert/strict';

import { scanContent, RULES } from '../../../scripts/check-no-hardcode.mjs';

function rulesOf(text, file) {
    return scanContent(text, file).map((hit) => hit.rule);
}

test('产品名文案不误报（"物理题库导出"不是路径）', () => {
    const text = `const title = config.title || '物理题库导出';\n// ${'物理题库'} v3 · 界面交互`;
    assert.deepEqual(rulesOf(text, 'runtime/v2/public/assets/app.js'), []);
});

test('R1 命中 用户目录绝对路径 与 Documents/物理题库 路径', () => {
    assert.ok(rulesOf(`const p = '/Users/alice/Documents/x';`, 'runtime/x.cjs').includes('R1'));
    assert.ok(rulesOf(`const p = 'C:\\\\Users\\\\bob\\\\data';`, 'runtime/x.cjs').includes('R1'));
    assert.ok(rulesOf(`p = "Documents/物理题库/physics-bank"`, 'runtime/x.cjs').includes('R1'));
});

test('R2 命中 homedir()，但配置模块白名单豁免', () => {
    assert.ok(rulesOf(`const p = path.join(os.homedir(), 'x');`, 'runtime/x.cjs').includes('R2'));
    assert.ok(!rulesOf(`const p = path.join(os.homedir(), 'x');`, 'runtime/v4/config/load.mjs').includes('R2'));
});

test('R3 命中 process.cwd()', () => {
    assert.ok(rulesOf(`const dir = process.cwd();`, 'scripts/x.mjs').includes('R3'));
});

test('R4 命中 端口字面量，配置默认值与端口定义脚本豁免', () => {
    assert.ok(rulesOf(`const port = 8799;`, 'runtime/x.cjs').includes('R4'));
    assert.ok(rulesOf(`const port = 5178;`, 'runtime/x.cjs').includes('R4'));
    assert.ok(!rulesOf(`const port = 8799;`, 'runtime/v4/config/load.mjs').includes('R4'));
    assert.ok(!rulesOf(`const port = 8799;`, 'scripts/service.sh').includes('R4'));
});

test('R5 命中平台命令，注释行不计', () => {
    assert.ok(rulesOf(`exec('osascript -e "..."')`, 'runtime/x.cjs').includes('R5'));
    assert.deepEqual(rulesOf(`// osascript 说明文字`, 'runtime/x.cjs'), []);
    assert.deepEqual(rulesOf(`# lsof 注释`, 'scripts/x.sh'), []);
});

test('规则表包含 5 条规则', () => {
    assert.deepEqual(RULES.map((rule) => rule.id), ['R1', 'R2', 'R3', 'R4', 'R5']);
});
