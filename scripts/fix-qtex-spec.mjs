#!/usr/bin/env node
/**
 * 题库 q.tex · gua TeX 规范修复器（默认 dry-run，只预览不写盘）
 *
 * 用法：
 *   node scripts/fix-qtex-spec.mjs [--bank <dir>] [--rules A12,A14,...] [--apply]
 *                                  [--backup <dir>] [--json <report>] [--limit <n>]
 *                                  [--ids ID1,ID2] [--diff <n>]
 *
 * 规则与检查脚本共用 scripts/qtex-spec-core.mjs；写盘前自动备份、逐题校验：
 *   - 所选规则必须全部消除；
 *   - A 级违规总数不得增加；
 *   - 任一断言失败则整题回滚，不写盘。
 * 不修改 meta.yml、不重建指纹、不调用 formatGuatex。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_BANK, FIXERS, checkText } from './qtex-spec-core.mjs';

function parseArgs(argv) {
  const o = {
    bank: process.env.PB3_BANK || DEFAULT_BANK,
    rules: null, apply: false, backup: null, json: null,
    limit: 0, ids: null, diff: 5,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bank' && argv[i + 1]) o.bank = argv[++i];
    else if (a === '--rules' && argv[i + 1]) o.rules = argv[++i].split(',').map(x => x.trim()).filter(Boolean);
    else if (a === '--apply') o.apply = true;
    else if (a === '--backup' && argv[i + 1]) o.backup = argv[++i];
    else if (a === '--json' && argv[i + 1]) o.json = argv[++i];
    else if (a === '--limit' && argv[i + 1]) o.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--ids' && argv[i + 1]) o.ids = new Set(argv[++i].split(',').map(x => x.trim()).filter(Boolean));
    else if (a === '--diff' && argv[i + 1]) o.diff = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--help' || a === '-h') { console.log('用法: node scripts/fix-qtex-spec.mjs [--bank <dir>] [--rules ...] [--apply] [--backup <dir>] [--json <f>] [--limit <n>] [--ids ...] [--diff <n>]'); process.exit(0); }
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
function indentOf(s, idx) {
  const ls = s.lastIndexOf('\n', idx - 1) + 1;
  return (s.slice(ls).match(/^[ \t]*/) || [''])[0];
}
function trimBlankRuns(s) {
  return s.replace(/\n(?:[ \t]*\n){2,}/g, '\n\n');
}
function replaceRange(s, from, to, replacement) {
  return s.slice(0, from) + replacement + s.slice(to);
}
function spliceBlock(s, from, to) {
  // 连同块外侧多余空行一起剪掉，保留一个换行分隔
  let a = from, b = to;
  while (a > 0 && s[a - 1] === '\n') a--;
  while (b < s.length && s[b] === '\n') b++;
  return { rest: s.slice(0, a) + s.slice(b), removed: s.slice(a, b) };
}
function reindentBlock(block, targetIndent) {
  const lines = block.replace(/^\n+|\n+$/g, '').split('\n');
  const common = lines.filter(l => l.trim()).reduce((acc, l) => {
    const m = l.match(/^[ \t]*/)[0];
    return acc === null ? m : (m.length < acc.length ? m : acc);
  }, null) || '';
  return lines.map(l => l.trim() ? targetIndent + l.slice(common.length) : '').join('\n');
}

function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opt.bank)) { console.error(`题库目录不存在: ${opt.bank}`); process.exit(2); }
  const wanted = opt.rules || FIXERS.map(f => f.id);
  const known = new Set(FIXERS.map(f => f.id));
  for (const r of wanted) if (!known.has(r)) { console.error(`未知规则: ${r}`); process.exit(2); }
  const fixers = FIXERS.filter(f => wanted.includes(f.id));
  const files = collectFiles(opt.bank);
  if (opt.ids) {
    for (const id of opt.ids) if (!known.has(id) && !/^PHY-/.test(id)) { console.error(`未知题号: ${id}`); process.exit(2); }
  }
  const beforeStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const backupDir = opt.apply ? (opt.backup || path.join(process.cwd(), 'docs/backups', beforeStamp + '-qtex-fix')) : null;
  if (backupDir) fs.mkdirSync(backupDir, { recursive: true });

  const report = { bank: opt.bank, dryRun: !opt.apply, rules: wanted, backupDir, total: files.length, changed: 0, appliedByRule: {}, skipped: [], errors: [], diffs: [] };
  for (const r of wanted) report.appliedByRule[r] = 0;

  for (const f of files) {
    const id = path.basename(path.dirname(f));
    if (opt.ids && !opt.ids.has(id)) continue;
    const raw = fs.readFileSync(f);
    let s = raw.toString('utf8');
    const orig = s;
    const before = checkText(raw);
    const beforeA = before.filter(x => x.level === 'A').length;
    const applied = [];
    // 最多 3 轮：处理一条修复触发另一条规则的级联情况（如 C02 历史模板迁移后触发 A13）
    for (let round = 0; round < 3; round++) {
      const hitIds = new Set(checkText(Buffer.from(s, 'utf8')).map(x => x.id));
      let roundChanged = false;
      for (const fixer of fixers) {
        const gate = hitIds.has(fixer.id) || (fixer.id === 'C02' && hitIds.has('A04'));
        if (!gate) continue; // 仅对命中该规则的题执行，避免扩大改动面
        try {
          const next = fixer.run(s);
          if (next && next !== s) { s = next; applied.push(fixer.id); roundChanged = true; }
        } catch (e) { report.errors.push({ id, rule: fixer.id, error: e.message }); }
      }
      if (!roundChanged) break;
    }
    if (s === orig) continue;
    const after = checkText(Buffer.from(s, 'utf8'));
    const afterA = after.filter(x => x.level === 'A').length;
    const beforeBC = before.filter(x => x.level !== 'A').length;
    const afterBC = after.filter(x => x.level !== 'A').length;
    const residual = [...new Set(after.filter(x => wanted.includes(x.id)).map(x => x.id))];
    if (afterA > beforeA || afterBC > beforeBC || residual.length) {
      report.skipped.push({ id, reason: `校验未通过：A ${beforeA}→${afterA}，BC ${beforeBC}→${afterBC}，所选规则残留 ${residual.join(',') || '无'}`, applied });
      continue;
    }
    report.changed++;
    for (const r of applied) report.appliedByRule[r]++;
    if (report.diffs.length < opt.diff) report.diffs.push({ id, applied, before: orig, after: s });
    if (opt.apply) {
      const dst = path.join(backupDir, id, 'q.tex');
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, raw);
      fs.writeFileSync(f, Buffer.from(s, 'utf8'));
    }
    if (opt.limit && report.changed >= opt.limit) break;
  }

  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(report, null, 2));
  console.log(`===== q.tex 规范修复（${opt.apply ? '已写盘' : 'DRY-RUN 预览'}） =====`);
  console.log(`扫描 ${report.total} 份 · 所选规则 ${wanted.join(',')}`);
  console.log(`可修复 ${report.changed} 题 · 校验跳过 ${report.skipped.length} 题 · 异常 ${report.errors.length} 处`);
  console.log('按规则生效题数：' + Object.entries(report.appliedByRule).filter(([, n]) => n).map(([k, n]) => `${k}=${n}`).join(' '));
  if (report.skipped.length) console.log('跳过样例：' + JSON.stringify(report.skipped.slice(0, 5)));
  if (report.errors.length) console.log('异常样例：' + JSON.stringify(report.errors.slice(0, 5)));
  if (opt.apply) console.log('备份目录：' + backupDir);
  if (opt.json) console.log('完整报告：' + opt.json);
}
if (process.argv[1] && import.meta.url === 'file://' + path.resolve(process.argv[1])) main();
