#!/usr/bin/env node
/**
 * 题库 q.tex · gua TeX 规范只读检查脚本
 *
 * 用法：
 *   node scripts/check-qtex-spec.mjs [--bank <dir>] [--json <out.json>] [--detail <n>] [--fail-on A|B|C|none]
 *
 * 默认题库：~/Documents/物理题库/physics-bank/bank（可用 --bank 或 PB3_BANK 覆盖）
 * 只读取、不修改任何 q.tex；退出码默认 0，--fail-on A 时存在 A 级违规返回 1。
 * 规则真源：scripts/qtex-spec-core.mjs（与 fix-qtex-spec.mjs 共用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_BANK, RULES, lineOf, snippet, buildContext } from './qtex-spec-core.mjs';

function parseArgs(argv) {
  const o = { bank: process.env.PB3_BANK || DEFAULT_BANK, json: null, detail: 12, failOn: 'none' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bank' && argv[i + 1]) o.bank = argv[++i];
    else if (a === '--json' && argv[i + 1]) o.json = argv[++i];
    else if (a === '--detail' && argv[i + 1]) o.detail = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--fail-on' && argv[i + 1]) o.failOn = argv[++i].toUpperCase();
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/check-qtex-spec.mjs [--bank <dir>] [--json <out.json>] [--detail <n>] [--fail-on A|B|C|none]');
      process.exit(0);
    }
  }
  return o;
}

function collectFiles(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'q.tex') out.push(p);
    }
  })(dir);
  return out.sort();
}

function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opt.bank)) { console.error(`题库目录不存在: ${opt.bank}`); process.exit(2); }
  const files = collectFiles(opt.bank);
  const byRule = Object.fromEntries(RULES.map(r => [r.id, { ...r, questions: new Set(), items: 0, samples: [] }]));
  const summary = { total: files.length, A: { questions: 0 }, B: { questions: 0 }, C: { questions: 0 } };
  const badQuestions = { A: new Set(), B: new Set(), C: new Set() };

  for (const f of files) {
    const id = path.basename(path.dirname(f));
    const raw = fs.readFileSync(f);
    const { s, c } = buildContext(raw);

    for (const r of RULES) {
      let bad = [];
      try { bad = r.check(s, c, raw) || []; } catch (e) { bad = [{ index: 0, message: `规则内部错误: ${e.message}` }]; }
      if (!bad.length) continue;
      const rec = byRule[r.id];
      rec.questions.add(id);
      rec.items += bad.length;
      for (const b of bad.slice(0, 3)) {
        if (rec.samples.length < opt.detail) rec.samples.push({ id, line: lineOf(s, b.index), snippet: snippet(s, b.index), message: b.message, fix: b.fix });
      }
      badQuestions[r.level].add(id);
    }
  }
  for (const lv of ['A', 'B', 'C']) summary[lv].questions = badQuestions[lv].size;
  summary.A.items = RULES.filter(r => r.level === 'A').reduce((n, r) => n + byRule[r.id].items, 0);
  summary.B.items = RULES.filter(r => r.level === 'B').reduce((n, r) => n + byRule[r.id].items, 0);
  summary.C.items = RULES.filter(r => r.level === 'C').reduce((n, r) => n + byRule[r.id].items, 0);

  const report = {
    bank: opt.bank,
    generatedAt: new Date().toISOString(),
    summary,
    rules: RULES.map(r => ({ id: r.id, level: r.level, name: r.name, questions: byRule[r.id].questions.size, items: byRule[r.id].items, samples: byRule[r.id].samples })),
  };

  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(report, null, 2));

  console.log(`===== 题库 q.tex gua 规范检查（只读） =====`);
  console.log(`扫描：${opt.bank} · 共 ${summary.total} 份`);
  for (const lv of ['A', 'B', 'C']) console.log(`  ${lv} 级：${RULES.filter(r => r.level === lv).length} 条规则，违规题 ${summary[lv].questions} 份，条目 ${summary[lv].items} 处`);
  console.log('');
  for (const r of report.rules) console.log(`  [${r.id}] ${r.name}：${r.questions} 题 / ${r.items} 处`);
  console.log('');
  if (opt.detail > 0) {
    console.log(`--- 样例（每规则最多 ${opt.detail} 条）---`);
    for (const r of report.rules) {
      for (const x of r.samples.slice(0, Math.min(3, opt.detail))) console.log(`  [${r.id}] ${x.id}:${x.line} ${x.message} | ${x.snippet}`);
    }
  }
  if (opt.json) console.log(`完整明细：${opt.json}`);
  if (opt.failOn !== 'NONE' && summary[opt.failOn] && summary[opt.failOn].questions > 0) process.exit(1);
}
main();
