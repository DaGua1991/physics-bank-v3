#!/usr/bin/env node
'use strict';

/**
 * 清洗逻辑唯一真源 → solver-web 副本。
 *
 * 生产加载：runtime/v2/public/assets/gua-markdown.js（public/index.html → assets/app.js）
 * solver-web 是独立部署的静态应用，必须自带一份，但**不允许手工编辑**。
 * 本脚本负责逐字节同步；`--check` 只校验不同步则退出 1（供测试/CI 使用）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'runtime', 'v2', 'public', 'assets', 'gua-markdown.js');
const TARGET = path.join(ROOT, 'solver-web', 'vendor', 'js', 'gua-markdown.js');
const checkOnly = process.argv.includes('--check');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

if (!fs.existsSync(SOURCE)) {
    console.error(`[sync-gua-markdown] 源文件不存在：${SOURCE}`);
    process.exit(1);
}
if (!fs.existsSync(path.dirname(TARGET))) {
    console.error(`[sync-gua-markdown] 目标目录不存在：${path.dirname(TARGET)}`);
    process.exit(1);
}

if (checkOnly) {
    if (!fs.existsSync(TARGET)) {
        console.error(`[sync-gua-markdown] 副本不存在：${TARGET}`);
        process.exit(1);
    }
    const sourceHash = sha256(SOURCE);
    const targetHash = sha256(TARGET);
    if (sourceHash !== targetHash) {
        console.error('[sync-gua-markdown] 两份实现已漂移：');
        console.error(`  生产   ${sourceHash}  ${SOURCE}`);
        console.error(`  副本   ${targetHash}  ${TARGET}`);
        console.error('  处理：运行 node scripts/sync-gua-markdown.mjs 重新同步');
        process.exit(1);
    }
    console.log(`[sync-gua-markdown] OK 两份逐字一致 sha256=${sourceHash}`);
    process.exit(0);
}

const before = fs.existsSync(TARGET) ? sha256(TARGET) : '(不存在)';
fs.copyFileSync(SOURCE, TARGET);
const after = sha256(TARGET);
if (after !== sha256(SOURCE)) {
    console.error('[sync-gua-markdown] 复制后校验失败');
    process.exit(1);
}
console.log(`[sync-gua-markdown] 已同步 ${path.relative(ROOT, TARGET)}`);
console.log(`  before=${before}`);
console.log(`  after =${after}`);
