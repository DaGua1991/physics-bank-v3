#!/usr/bin/env node
/**
 * 5 万题夹具生成器（M1 · CR-01 基准用）。
 * 用法：node scripts/v4/make-fixtures.mjs [--out DIR] [--total 50000] [--source DIR] [--clean]
 *   - 真实库只读克隆（默认取 <repo>/../pb-v4-sandbox/data，或 PB4_FIXTURE_SOURCE / --source）
 *   - 合成题补齐到 total：结构合法（meta.yml + q.tex），题干/知识/标签分布取自真实模板
 *   - 只允许写到 /tmp 或名称含 v4-fixture 的目录；--clean 只清理该目录
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const TOTAL = Number(arg('total', '50000'));
const OUT = path.resolve(arg('out', path.join(os.tmpdir(), 'v4-fixture')));
const SOURCE = path.resolve(arg('source', process.env.PB4_FIXTURE_SOURCE || path.join(ROOT, '..', 'pb-v4-sandbox', 'data')));
const CLEAN = args.includes('--clean');
const FROM = Number(arg('from', '1')); // 断点续跑：从第 FROM 条合成题继续
const TO = arg('to', '');            // 断点续跑：到第 TO 条为止（缺省到 need）

function assertSafeTarget(dir) {
    const underTmp = dir === os.tmpdir() || dir.startsWith(os.tmpdir() + path.sep) || dir.startsWith('/tmp/') || dir.startsWith('/private/tmp/');
    const named = dir.includes('v4-fixture');
    if (!underTmp && !named) {
        console.error(`拒绝操作：夹具目录必须是 /tmp 下或名称含 v4-fixture（当前 ${dir}）`);
        process.exit(2);
    }
}

assertSafeTarget(OUT);

if (CLEAN) {
    if (fs.existsSync(OUT)) fs.rmSync(OUT, { recursive: true, force: true });
    console.log(`已清理：${OUT}`);
    process.exit(0);
}

const sourceBank = path.join(SOURCE, 'bank');
if (!fs.existsSync(sourceBank)) {
    console.error(`找不到真实题库：${sourceBank}（可用 --source 指定）`);
    process.exit(2);
}

const started = Date.now();
if (fs.existsSync(OUT)) {
    console.log(`夹具目录已存在，复用：${OUT}`);
} else {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    const cp = spawnSync('cp', ['-cR', sourceBank, path.join(OUT, 'bank')], { stdio: 'inherit' });
    if (cp.status !== 0) {
        fs.mkdirSync(path.join(OUT, 'bank'), { recursive: true });
        const cp2 = spawnSync('cp', ['-a', sourceBank + '/.', path.join(OUT, 'bank') + '/'], { stdio: 'inherit' });
        if (cp2.status !== 0) process.exit(1);
    }
    console.log(`已克隆真实题库 → ${path.join(OUT, 'bank')}（${((Date.now() - started) / 1000).toFixed(1)}s）`);
}

const bankDir = path.join(OUT, 'bank');
const realDirs = fs.readdirSync(bankDir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^[A-Za-z]+-\d{4}-\d+$/.test(e.name) && !e.name.startsWith('SYN-')).map((e) => e.name);
const realCount = realDirs.length;

if (realCount >= TOTAL) {
    console.log(`真实题 ${realCount} ≥ 目标 ${TOTAL}，无需合成`);
    process.exit(0);
}

// —— 取样模板：meta 与 q.tex 各取一批（等距抽样，覆盖不同题型/轨道） ——
const pick = (count) => {
    const step = Math.max(1, Math.floor(realDirs.length / count));
    const out = [];
    for (let i = 0; i < realDirs.length && out.length < count; i += step) out.push(realDirs[i]);
    return out;
};
const templates = [];
for (const dir of pick(60)) {
    try {
        const meta = fs.readFileSync(path.join(bankDir, dir, 'meta.yml'), 'utf8');
        let tex = '';
        try { tex = fs.readFileSync(path.join(bankDir, dir, 'q.tex'), 'utf8'); } catch { tex = ''; }
        if (meta.trim() !== '') templates.push({ meta, tex });
    } catch { /* 模板读不到就跳过 */ }
}
if (templates.length === 0) {
    console.error('没有可用的 meta 模板');
    process.exit(1);
}

const need = TOTAL - realCount;
const pad5 = (n) => String(n).padStart(5, '0');
let created = 0;
let lastLog = Date.now();

const upper = TO === '' ? need : Math.min(need, Number(TO));
for (let i = Math.max(1, FROM); i <= upper; i += 1) {
    const tpl = templates[i % templates.length];
    const id = `SYN-2030-${pad5(i)}`;
    const dir = path.join(bankDir, `SYN-2030-${pad5(i)}`);
    fs.mkdirSync(dir, { recursive: true });

    const iso = new Date(Date.UTC(2025, 0, 1) + Math.floor(((i * 7919) % 100000) / 100000 * 365 * 24 * 3600 * 1000)).toISOString();
    const fp = crypto.createHash('sha256').update(`synthetic:${id}`).digest('hex');

    let meta = tpl.meta
        .replace(/^id:.*$/m, `id: ${id}`)
        .replace(/^created:.*$/m, `created: '${iso}'`)
        .replace(/^updated:.*$/m, `updated: '${iso}'`)
        .replace(/^fingerprint:.*$/m, `fingerprint: ${fp}`);
    // 若模板没有 created/updated/fingerprint 行则补在末尾（保持可解析的 YAML 块风格）
    if (!/^created:/m.test(meta)) meta += `\ncreated: '${iso}'`;
    if (!/^updated:/m.test(meta)) meta += `\nupdated: '${iso}'`;
    if (!/^fingerprint:/m.test(meta)) meta += `\nfingerprint: ${fp}`;
    fs.writeFileSync(path.join(dir, 'meta.yml'), meta, 'utf8');

    // 题干：按 i 取模板轮转；偶尔追加一段句尾变化，避免摘要完全相同（不改变结构合法性判定）
    let tex = tpl.tex || '\\begin{djyproblem}\n题干占位。\n\\end{djyproblem}\n';
    if (i % 7 === 0) tex = tex.replace(/\n$/, ` 第${i}题变体。\n`);
    fs.writeFileSync(path.join(dir, 'q.tex'), tex, 'utf8');
    created += 1;
    if (Date.now() - lastLog > 5000) {
        lastLog = Date.now();
        console.log(`  合成进度 ${created}/${need}（${((Date.now() - started) / 1000).toFixed(0)}s）`);
    }
}

const synthOnDisk = fs.readdirSync(bankDir).filter((name) => name.startsWith('SYN-')).length;
fs.writeFileSync(path.join(OUT, 'fixture.json'), JSON.stringify({ generatedAt: new Date().toISOString(), source: SOURCE, real: realCount, synthetic: synthOnDisk, total: realCount + synthOnDisk }, null, 2));
console.log(`完成：真实 ${realCount} + 合成 ${synthOnDisk}（本次新建 ${created}）= ${realCount + synthOnDisk} 题；用时 ${((Date.now() - started) / 1000).toFixed(1)}s → ${OUT}`);
