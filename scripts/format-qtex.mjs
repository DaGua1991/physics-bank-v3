#!/usr/bin/env node
/**
 * 存量 q.tex 格式整理（一次性/按需工具）。
 *
 * 默认 dry-run：只扫描并输出统计（不写任何文件）。
 * 仅当显式传 --apply 时才备份并写回，随后重建 index。
 *
 * 用法：
 *   node scripts/format-qtex.mjs [--root <bankRoot>] [--diff N] [--json]
 *   node scripts/format-qtex.mjs --apply [--root <bankRoot>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatGuatex } = require('../runtime/v1/lib/host/tex-format.cjs');
const { extractQtexAnswers } = require('../runtime/v1/lib/host/qtex-answers.cjs');
const { layout } = require('../runtime/v1/lib/host/paths.cjs');
const { rebuildIndex } = require('../runtime/v1/lib/host/indexer.cjs');
const configStore = require('../runtime/config-store.cjs');

const args = process.argv.slice(2);
function flag(name, fallback = '') {
    const at = args.indexOf(name);
    if (at < 0) return fallback;
    return args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : fallback;
}
const apply = args.includes('--apply');
const asJson = args.includes('--json');
const diffLimit = Number(flag('--diff', '0')) || 0;
const rootArg = flag('--root', '');
const bankRoot = path.resolve(rootArg || configStore.resolveBankRoot() || '');
if (bankRoot === '' || !fs.existsSync(path.join(bankRoot, 'bank'))) {
    console.error('找不到题库根（用 --root 指定，或确认 PHYSICS_BANK_ROOT / 配置已就绪）');
    process.exit(2);
}

/** 去行首空白 + 连续空行压 1，用于校验“只改格式不改内容”。 */
function skeleton(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/^[ \t]+/, ''));
    const out = [];
    let blank = false;
    for (const line of lines) {
        if (line.trim() === '') { blank = out.length > 0; continue; }
        if (blank) { out.push(''); blank = false; }
        out.push(line);
    }
    return out.join('\n');
}

const bankDir = path.join(bankRoot, 'bank');
const ids = fs.readdirSync(bankDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && fs.existsSync(path.join(bankDir, entry.name, 'q.tex')))
    .map((entry) => entry.name)
    .sort();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupRoot = apply ? path.join(bankRoot, 'backups', `format-${stamp}`) : null;
const stats = { total: ids.length, changed: 0, unchanged: 0, failed: 0, warnings: 0, invariantViolations: 0, bytesBefore: 0, bytesAfter: 0, samples: [], applied: 0 };
const changedIds = [];
const warningCounts = {};
const diffs = [];
const jsonRows = [];

for (const id of ids) {
    const file = path.join(bankDir, id, 'q.tex');
    let before;
    try {
        before = fs.readFileSync(file, 'utf8');
    } catch {
        stats.failed += 1;
        continue;
    }
    const out = formatGuatex(before);
    for (const warning of out.warnings) warningCounts[warning] = (warningCounts[warning] ?? 0) + 1;
    if (!out.ok) {
        stats.failed += 1;
        stats.warnings += 1;
        jsonRows.push({ id, ok: false, warnings: out.warnings });
        continue;
    }
    if (!out.changed) { stats.unchanged += 1; continue; }

    // 不变量核对：内容逐行（去行首空白）+ 答案抽取必须一致
    // 答案/解析字段可能内含多行 LaTeX（含规范图块），整理后会多出行首缩进；
    // 比对时统一按“仅行首空白与连续空行可不同”的口径，确保文字内容逐字未变
    const sameSkeleton = skeleton(before) === skeleton(out.tex);
    const answersOf = (text) => {
        const parsed = extractQtexAnswers(text);
        return JSON.stringify({
            answer: skeleton(parsed.answer),
            analysis: skeleton(parsed.analysis),
            choice: skeleton(parsed.choice),
            da: skeleton(parsed.da)
        });
    };
    const sameAnswer = answersOf(before) === answersOf(out.tex);
    if (!sameSkeleton || !sameAnswer) {
        stats.invariantViolations += 1;
        stats.failed += 1;
        jsonRows.push({ id, ok: false, reason: !sameSkeleton ? 'skeleton-changed' : 'answer-changed' });
        continue;
    }
    stats.changed += 1;
    stats.bytesBefore += Buffer.byteLength(before);
    stats.bytesAfter += Buffer.byteLength(out.tex);
    changedIds.push(id);
    stats.samples.push(id);
    jsonRows.push({ id, ok: true, warnings: out.warnings });
    if (diffLimit > 0 && diffs.length < diffLimit) {
        const a = before.split('\n');
        const b = out.tex.split('\n');
        const first = a.findIndex((line, i) => line !== b[i]);
        diffs.push(`--- ${id} (first diff line ${first + 1})\n- ${JSON.stringify(a[first] ?? '')}\n+ ${JSON.stringify(b[first] ?? '')}`);
    }

    if (apply) {
        const dest = path.join(backupRoot, id);
        fs.mkdirSync(dest, { recursive: true });
        fs.copyFileSync(file, path.join(dest, 'q.tex'));
        const temp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(temp, out.tex, 'utf8');
        fs.renameSync(temp, file);
        stats.applied += 1;
    }
}

if (apply && stats.applied > 0) {
    const dirs = layout(bankRoot);
    rebuildIndex(dirs);
    stats.indexRebuilt = true;
    stats.backupRoot = backupRoot;
}

if (asJson) {
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', bankRoot, ...stats, warningCounts, rows: jsonRows }, null, 2));
} else {
    console.log(`[${apply ? 'APPLY' : 'DRY-RUN'}] 题库：${bankRoot}`);
    console.log(`共 ${stats.total} 份 q.tex：可整理 ${stats.changed}，无需改动 ${stats.unchanged}，失败/放弃 ${stats.failed}，不变量违例 ${stats.invariantViolations}`);
    console.log(`告警分布：${JSON.stringify(warningCounts)}`);
    if (stats.changed > 0) console.log(`可整理部分体积：${stats.bytesBefore} → ${stats.bytesAfter} 字节`);
    if (changedIds.length > 0) console.log(`样例：${changedIds.slice(0, 10).join(', ')}${changedIds.length > 10 ? ' …' : ''}`);
    if (diffs.length > 0) console.log(diffs.join('\n'));
    if (apply) console.log(`已写回 ${stats.applied} 份；备份：${stats.backupRoot}；索引已重建：${stats.indexRebuilt === true}`);
    else if (stats.changed > 0) console.log('未写入任何文件。确认无误后加 --apply 执行（会先备份并重建索引）。');
}
