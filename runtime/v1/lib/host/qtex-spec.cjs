'use strict';
/**
 * q.tex 规范检查与无损修复 · 单一真源（同步 CJS）
 * 供 v1 commit/staging、v2 ESM 写库模块、scripts/check-qtex-spec.mjs 与 scripts/fix-qtex-spec.mjs 共用。
 * 规则与修复算子与存量修复批次完全一致，禁止在别处复制实现。
 */
const os = require('node:os');
const path = require('node:path');
const HOME_DIR = process.env.HOME || process.env.USERPROFILE || '';
const DEFAULT_BANK = process.env.PHYSICS_BANK_ROOT ? path.join(process.env.PHYSICS_BANK_ROOT, 'bank') : path.join(HOME_DIR, 'Documents', '物理题库', 'physics-bank', 'bank');
const OPTION_ALIASES = ['djyoneLineOption', 'djytwoLineOption', 'djyfourLineOption'];
const BAD_ROMAN = ['djyRomen', 'djyroman'];
function lineOf(s, idx) {
  let n = 1;
  for (let i = 0; i < idx; i++) if (s[i] === '\n') n++;
  return n;
}
function snippet(s, idx) {
  const a = s.slice(0, idx).split('\n');
  const line = a[a.length - 1] || '';
  return line.trim().slice(0, 140);
}
function bracedArg(s, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (depth === 0) return { content: s.slice(openIdx + 1, i), end: i + 1 }; }
  }
  return null;
}
function isInComment(s, idx) {
  const ls = s.lastIndexOf('\n', idx - 1) + 1;
  return s.slice(ls, idx).replace(/\\%/g, '').includes('%');
}
function findCmd(s, name) {
  const re = new RegExp('\\\\' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z])', 'g');
  const out = [];
  let m;
  while ((m = re.exec(s))) {
    if (isInComment(s, m.index)) continue;
    let j = m.index + m[0].length;
    while (j < s.length && /\s/.test(s[j])) j++;
    let opt = null;
    if (s[j] === '[') {
      const k = s.indexOf(']', j);
      if (k !== -1) { opt = s.slice(j + 1, k); j = k + 1; while (j < s.length && /\s/.test(s[j])) j++; }
    }
    const args = [];
    while (s[j] === '{') {
      const r = bracedArg(s, j);
      if (!r) break;
      args.push(r.content);
      j = r.end;
      while (j < s.length) {
        if (/\s/.test(s[j])) { j++; continue; }
        if (s[j] === '%') { while (j < s.length && s[j] !== '\n') j++; continue; } // 参数间的行注释
        break;
      }
    }
    out.push({ index: m.index, end: j, opt, args });
  }
  return out;
}
function findEnv(s, name) {
  const re = new RegExp('\\\\(begin|end)\\{' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}', 'g');
  const begins = [], ends = [];
  let m;
  while ((m = re.exec(s))) (m[1] === 'begin' ? begins : ends).push({ index: m.index, end: m.index + m[0].length });
  return { begins, ends };
}
function figBlocks(s) {
  const blocks = [];
  const re = /% >>> physics-bank figs:(?:end|stem)/g;
  let m;
  while ((m = re.exec(s))) {
    const tag = '% <<< physics-bank figs:' + m[0].slice('% >>> physics-bank figs:'.length);
    const close = s.indexOf(tag, m.index);
    if (close !== -1) blocks.push({ from: m.index, to: close + tag.length });
  }
  if (blocks.length) return blocks;
  // 无 figs 块时只认 center / flushright 环境内的图片；选项内、表格内裸图不视作插图块
  const reInc = /\\includegraphics\b/g;
  while ((m = reInc.exec(s))) {
    if (isInComment(s, m.index)) continue;
    const b = s.lastIndexOf('\\begin{', m.index);
    const env = b !== -1 ? (s.slice(b).match(/^\\begin\{([^}]+)\}/) || [])[1] : null;
    if (b !== -1 && (env === 'center' || env === 'flushright')) {
      const e = s.indexOf('\\end{' + env + '}', m.index);
      blocks.push({ from: b, to: e !== -1 ? e + ('\\end{' + env + '}').length : m.index + m[0].length });
    }
  }
  return blocks;
}
function hasBlankAround(s, from, to) {
  // figs 注释块：检查标记行外侧的前后空行，而非块内 \begin{center} 的相邻行
  if (s.slice(from, from + 25).startsWith('% >>> physics-bank figs:')) {
    const a = s.slice(0, from).split('\n');
    const b = s.slice(to).split('\n');
    return (a[a.length - 2] || '').trim() === '' && (b[1] || '').trim() === '';
  }
  const a = s.slice(0, from).split('\n');
  const b = s.slice(to).split('\n');
  return (a[a.length - 2] || '').trim() === '' && (b[1] || '').trim() === '';
}
function classify(s, kh, tk, xx) {
  if (tk.length) return 'fill'; // 填空/实验题（可含小问内选项）
  if (kh.length || xx.length) return 'choice';
  return 'calc';
}
const isLetters = (x) => /^[A-E]{1,5}$/.test(x.trim());
const isSourceOpt = (x) => /【.*】|《|高考|模拟|真题|卷|·|篇|练|测|20\d{2}|19\d{2}/.test(x);

// 规则注册表：每条返回 [{line, snippet, message, fix}]
const RULES = [
  {
    id: 'A01', level: 'A', name: '单环境文件骨架',
    check(s, c) {
      const bad = [];
      const p = c.env.djyproblem;
      if (p.begins.length !== 1 || p.ends.length !== 1) bad.push({ index: 0, message: `djyproblem begin=${p.begins.length} end=${p.ends.length}`, fix: '保持唯一一对 djyproblem 环境' });
      if (p.begins.length && !/^\\begin\{djyproblem\}/.test(s)) bad.push({ index: 0, message: '首行不是 \\begin{djyproblem}', fix: '环境起始行置于文件首行' });
      if (p.ends.length) {
        const last = s.slice(p.ends[0].end).trim();
        if (last !== '') bad.push({ index: p.ends[0].index, message: '\\end{djyproblem} 之后仍有非空内容', fix: '出处移入可选参数，删除环境外内容' });
      }
      return bad;
    },
  },
  {
    id: 'A02', level: 'A', name: 'UTF-8 / LF / 无 BOM / 末尾单换行',
    check(s, c, raw) {
      const bad = [];
      if (raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF) bad.push({ index: 0, message: '含 UTF-8 BOM', fix: '去除 BOM' });
      if (s.includes('\r')) bad.push({ index: s.indexOf('\r'), message: '含 CR（非 LF）', fix: '统一 LF' });
      if (!s.endsWith('\n')) bad.push({ index: s.length, message: '末尾缺换行', fix: '末尾补一个换行' });
      else if (s.endsWith('\n\n')) bad.push({ index: s.length - 2, message: '末尾多个空行', fix: '末尾只留一个换行' });
      if (/^\n/.test(s)) bad.push({ index: 0, message: '文件首部有空行', fix: '删除首部空行' });
      return bad;
    },
  },
  {
    id: 'A03', level: 'A', name: '纯 Tab 缩进',
    check(s) {
      const bad = [];
      for (const m of s.matchAll(/^([ \t]+)/gm)) if (m[1].includes(' ')) bad.push({ index: m.index, message: '行首含空格缩进', fix: '改为 Tab 缩进' });
      return bad;
    },
  },
  {
    id: 'A04', level: 'A', name: '出处统一写入 djyproblem 可选参数，禁用 \\par\\hfill 尾注',
    check(s, c) {
      const bad = [];
      for (const m of s.matchAll(/\\par\\hfill/g)) bad.push({ index: m.index, message: '存在 \\par\\hfill（出处尾注或作答位修饰）', fix: '出处移入 \\begin{djyproblem}[出处]，删除 \\par\\hfill' });
      for (const m of s.matchAll(/\\quad\{\}\s*【[^】]*】/g)) bad.push({ index: m.index, message: '题干前用 \\quad{} 挂来源标签', fix: '删除 \\quad{}，来源移入可选参数' });
      const opt = c.beginOpt;
      if (opt !== null) {
        if (isLetters(opt) || /^\(\d+\)\s*[A-E]/.test(opt)) bad.push({ index: 0, message: `可选参数疑似答案：[${opt.slice(0, 40)}]`, fix: '可选参数只放短出处，答案移至 \\djykh{} 或 \\djyda{}' });
      }
      return bad;
    },
  },
  {
    id: 'A05', level: 'A', name: '\\djykh 前禁止 \\par\\hfill（模板已重定义）',
    check(s, c) {
      const bad = [];
      for (const kh of c.kh) {
        const before = s.slice(Math.max(0, kh.index - 80), kh.index);
        if (/\\par\\hfill/.test(before)) bad.push({ index: kh.index, message: '\\djykh 前出现 \\par\\hfill', fix: '删除 \\par\\hfill' });
      }
      return bad;
    },
  },
  {
    id: 'A06', level: 'A', name: '\\djykh 参数格式（答案占位或纯字母）与顺序',
    check(s, c) {
      const bad = [];
      for (const kh of c.kh) {
        const a = (kh.args[0] || '').trim();
        if (a !== '答案' && !isLetters(a)) bad.push({ index: kh.index, message: `\\djykh{${a.slice(0, 40)}} 非「答案」占位或纯字母`, fix: '无答案写 \\djykh{答案}；有答案写 \\djykh{A} / \\djykh{BC}' });
      }
      if (c.kh.length && c.xx.length && !c.hasMinipage) {
        const k = c.kh[0].index, x = c.xx[0].index;
        if (k > x) bad.push({ index: k, message: '\\djykh 位于 \\djyxx 之后', fix: '将 \\djykh{} 移至 \\djyxx{} 之前' });
      }
      return bad;
    },
  },
  {
    id: 'A07', level: 'A', name: '\\djyxx 四参数（可选 [n] 兼容）',
    check(s, c) {
      const bad = [];
      for (const xx of c.xx) {
        if (xx.args.length !== 4) bad.push({ index: xx.index, message: `\\djyxx 参数个数=${xx.args.length}`, fix: '写为 \\djyxx{A}{B}{C}{D}（可选 [n] 兼容）' });
      }
      return bad;
    },
  },
  {
    id: 'A08', level: 'A', name: '\\djytk 恒为答案占位，真实答案迁移至 \\djyda{}',
    check(s, c) {
      const bad = [];
      for (const tk of c.tk) {
        const a = (tk.args[0] || '').trim();
        if (a !== '答案') bad.push({ index: tk.index, message: `\\djytk{${a.slice(0, 40)}} 含非占位内容`, fix: '答案迁入 \\djyda{}，此处恢复 \\djytk{答案}' });
      }
      return bad;
    },
  },
  {
    id: 'A09', level: 'A', name: '无答案无解析时必须有「答案」占位',
    check(s, c) {
      const bad = [];
      const hasRealAns = c.kh.some(k => (k.args[0] || '').trim() !== '答案') || c.da.length > 0 || c.tk.some(t => (t.args[0] || '').trim() !== '答案');
      if (hasRealAns || c.jiexi.begins.length) return bad;
      if (c.type === 'choice' && !c.kh.some(k => (k.args[0] || '').trim() === '答案')) bad.push({ index: 0, message: '选择题无答案无解析且缺 \\djykh{答案}', fix: '补 \\djykh{答案}' });
      if (c.type === 'fill' && !c.tk.some(t => (t.args[0] || '').trim() === '答案')) bad.push({ index: 0, message: '填空/实验题无答案无解析且缺 \\djytk{答案}', fix: '补 \\djytk{答案}' });
      return bad;
    },
  },
  {
    id: 'A10', level: 'A', name: '末尾结构：djyda 在 djyjiexi 之前，djyjiexi 收尾',
    check(s, c) {
      const bad = [];
      const da = c.da, jx = c.jiexi;
      if (da.length && jx.begins.length) {
        if (da[0].index > jx.begins[0].index) bad.push({ index: da[0].index, message: '\\djyda{} 位于 djyjiexi 之后', fix: '先 \\djyda{}，后 \\begin{djyjiexi}' });
      }
      if (jx.ends.length) {
        const tail = s.slice(jx.ends[jx.ends.length - 1].end);
        const afterJx = tail.replace(/\\end\{djyproblem\}\s*$/, '').trim();
        if (afterJx !== '') bad.push({ index: jx.ends[jx.ends.length - 1].index, message: '\\end{djyjiexi} 之后仍有内容', fix: 'djyjiexi 作为 djyproblem 内最后一块' });
      }
      if (c.type === 'choice' && da.length) bad.push({ index: da[0].index, message: '选择题含 \\djyda{}', fix: '选择题答案写在 \\djykh{} 中，删除 \\djyda{}' });
      if (c.type === 'fill' && c.hasRealAns && !da.length) bad.push({ index: 0, message: '填空/实验题有答案但缺 \\djyda{}', fix: '将答案写入题干后的 \\djyda{} 并保留 \\djytk{答案}' });
      return bad;
    },
  },
  {
    id: 'A11', level: 'A', name: 'djyjiexi 环境配对',
    check(s, c) {
      const bad = [];
      if (c.jiexi.begins.length !== c.jiexi.ends.length) bad.push({ index: 0, message: `djyjiexi begin=${c.jiexi.begins.length} end=${c.jiexi.ends.length}`, fix: '补齐配对' });
      return bad;
    },
  },
  {
    id: 'A12', level: 'A', name: '命令拼写：\\djyRomen / \\djyroman → \\djyRoman',
    check(s) {
      const bad = [];
      for (const cmd of BAD_ROMAN) {
        const re = new RegExp('\\\\' + cmd + '(?![A-Za-z])', 'g');
        for (const m of s.matchAll(re)) bad.push({ index: m.index, message: `旧拼写 \\${cmd}`, fix: '替换为 \\djyRoman' });
      }
      return bad;
    },
  },
  {
    id: 'A13', level: 'A', name: '插图位置（无分栏选择题 / 计算题）与图环境前后空行',
    check(s, c) {
      const bad = [];
      const figs = c.figs;
      if (!figs.length) return bad;
      if (c.type === 'choice' && c.hasMinipage) return bad; // 分栏环境不约束位置
      if (c.type === 'choice') {
        const k = c.kh.length ? c.kh[0].index : -1;
        const x = c.xx.length ? c.xx[0].index : -1;
        for (const g of figs) {
          if (k >= 0 && x > k && !(g.from > k && g.to < x)) bad.push({ index: g.from, message: '选择题插图不在 \\djykh{} 与 \\djyxx{} 之间', fix: '将插图块移至 \\djykh{} 与 \\djyxx{} 之间' });
          if (!hasBlankAround(s, g.from, g.to)) bad.push({ index: g.from, message: '图环境前后缺空行', fix: '图环境前后各留一空行' });
        }
      } else if (c.type === 'calc') {
        const enBegins = c.env.enumerate.begins;
        const enEnds = c.env.enumerate.ends;
        const enStart = enBegins.length ? enBegins[0].index : -1;
        const lower = enEnds.length ? enEnds[enEnds.length - 1].index : -1;
        const upper = c.da.length ? c.da[0].index : (c.jiexi.begins.length ? c.jiexi.begins[0].index : s.length);
        // 多图随小问分布时不约束插图位置（图与 \item 的对应关系不可破坏）
        const inEnumerate = figs.filter(g => enStart >= 0 && g.from > enStart && g.to < lower).length;
        const skipPos = figs.length > 1 && inEnumerate > 0;
        for (const g of figs) {
          if (!skipPos && !(g.from > lower && g.to < upper)) bad.push({ index: g.from, message: '计算题插图不在问题之后 / \\djyda{} 之前', fix: '有小问则置于 \\end{enumerate} 后、\\djyda{} 前' });
          if (!hasBlankAround(s, g.from, g.to)) bad.push({ index: g.from, message: '图环境前后缺空行', fix: '图环境前后各留一空行' });
        }
      } else {
        for (const g of figs) if (!hasBlankAround(s, g.from, g.to)) bad.push({ index: g.from, message: '图环境前后缺空行', fix: '图环境前后各留一空行' });
      }
      return bad;
    },
  },
  {
    id: 'A14', level: 'A', name: '插图环境按题型：计算题 flushright，选择/实验/填空 center',
    check(s, c) {
      const bad = [];
      if (c.type === 'choice' && c.hasMinipage) return bad; // 分栏环境不动
      const want = c.type === 'calc' ? 'flushright' : 'center';
      for (const g of c.figs) {
        const m = s.slice(g.from, g.to).match(/\\begin\{(center|flushright)\}/);
        const env = m ? m[1] : 'none';
        if (env !== want) bad.push({ index: g.from, message: `插图环境为 ${env}，应为 ${want}`, fix: `改用 \\begin{${want}}…\\end{${want}}` });
      }
      return bad;
    },
  },
  {
    id: 'A15', level: 'A', name: '\\djyxx 选项图片不加环境包裹，直接 \\includegraphics',
    check(s, c) {
      const bad = [];
      for (const x of c.xx) for (const a of x.args) {
        if (!/\\includegraphics/.test(a)) continue;
        if (/\\begin\{(center|flushright|minipage|figure)\}/.test(a)) bad.push({ index: x.index, message: '\\djyxx 参数内图片被环境包裹', fix: '去掉环境包裹，参数内直接写 \\includegraphics[...]{...}' });
      }
      return bad;
    },
  },
  {
    id: 'B01', level: 'B', name: '行内公式用 $…$，避免 $$ / \\(…\\)',
    check(s) {
      const bad = [];
      for (const m of s.matchAll(/\$\$|\\[()]/g)) bad.push({ index: m.index, message: `非标准定界符 ${m[0]}`, fix: '行内用 $…$，独立成行用 \\[…\\]' });
      return bad;
    },
  },
  {
    id: 'B02', level: 'B', name: '插图路径 fig/qN.png',
    check(s, c) {
      const bad = [];
      for (const g of c.figs) for (const m of s.slice(g.from, g.to).matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        if (!/^fig\/q\d+\.(png|jpg|jpeg|pdf|svg)$/i.test(m[1].trim())) bad.push({ index: g.from + m.index, message: `插图路径 ${m[1]}`, fix: '统一为 fig/qN.png' });
      }
      return bad;
    },
  },
  {
    id: 'B03', level: 'B', name: '插图显式 width=Xcm',
    check(s, c) {
      const bad = [];
      for (const g of c.figs) for (const m of s.slice(g.from, g.to).matchAll(/\\includegraphics(?:\[([^\]]*)\])?\{/g)) {
        if (!/(?:^|,)\s*width\s*=\s*[\d.]+\s*cm\b/.test(m[1] || '')) bad.push({ index: g.from + m.index, message: '插图缺 width=Xcm', fix: '显式给出 width=<数值>cm' });
      }
      return bad;
    },
  },
  {
    id: 'B05', level: 'B', name: 'figs 注释块成对包裹',
    check(s, c) {
      const bad = [];
      if (!c.figs.length) return bad;
      const opens = (s.match(/% >>> physics-bank figs:(?:end|stem)/g) || []).length;
      const closes = (s.match(/% <<< physics-bank figs:(?:end|stem)/g) || []).length;
      if (opens !== closes) bad.push({ index: 0, message: `figs 标记不成对：${opens} / ${closes}`, fix: '补齐成对标记' });
      else if (opens === 0) bad.push({ index: c.figs[0].from, message: '插图未用 figs 注释块包裹', fix: '加 % >>> / % <<< physics-bank figs:end' });
      return bad;
    },
  },
  {
    id: 'C01', level: 'C', name: 'djyproblem 可选参数非出处内容',
    check(s, c) {
      const bad = [];
      const opt = c.beginOpt;
      if (opt !== null && !isSourceOpt(opt)) bad.push({ index: 0, message: `可选参数非标准出处：[${opt.slice(0, 50)}]`, fix: '出处统一写短来源标签；无出处留空' });
      return bad;
    },
  },
  {
    id: 'C02', level: 'C', name: '选项命令别名',
    check(s, c) {
      const bad = [];
      for (const a of OPTION_ALIASES) for (const m of s.matchAll(new RegExp('\\\\' + a + '(?![A-Za-z])', 'g'))) bad.push({ index: m.index, message: `别名 \\${a}`, fix: '统一为 \\djyxx{A}{B}{C}{D}' });
      return bad;
    },
  },
  {
    id: 'C03', level: 'C', name: '其他历史变体（TODO 注释、尾注）',
    check(s) {
      const bad = [];
      for (const m of s.matchAll(/% TODO:|% p0-verify/g)) bad.push({ index: m.index, message: m[0], fix: '历史遗留，建议清理' });
      return bad;
    },
  },
];


function buildContext(raw) {
  const s = raw.toString('utf8');
  const begin = s.match(/^\\begin\{djyproblem\}([^\n]*)/);
  const optM = begin && begin[1].match(/^\s*\[([^\]]*)\]/);
  const c = {
    beginOpt: optM ? optM[1].trim() : null,
    env: {
      djyproblem: findEnv(s, 'djyproblem'),
      djyjiexi: findEnv(s, 'djyjiexi'),
      enumerate: findEnv(s, 'enumerate'),
    },
    kh: findCmd(s, 'djykh'),
    tk: findCmd(s, 'djytk'),
    da: findCmd(s, 'djyda'),
    xx: findCmd(s, 'djyxx'),
    jiexi: findEnv(s, 'djyjiexi'),
    figs: figBlocks(s),
    hasMinipage: /\\begin\{minipage\}/.test(s),
  };
  c.type = classify(s, c.kh, c.tk, c.xx);
  c.hasRealAns = c.kh.some(k => !['答案', ''].includes((k.args[0] || '').trim())) || c.da.length > 0 || c.tk.some(t => (t.args[0] || '').trim() !== '答案');
  return { s, c, raw };
}

function checkText(raw) {
  const { s, c } = buildContext(raw);
  const out = [];
  for (const r of RULES) {
    try {
      for (const b of (r.check(s, c, raw) || [])) out.push({ id: r.id, level: r.level, ...b });
    } catch (e) {
      out.push({ id: r.id, level: r.level, index: 0, message: '规则内部错误: ' + e.message });
    }
  }
  return out;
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

const FIXERS = [
  {
    id: 'C02', run(s) {
      // 历史模板：djyproblem[答案]{知识点} + \djyselectArea + \djyXxxLineOption + \tcblower
      const beg = s.match(/^\\begin\{djyproblem\}\[([^\]]*)\]\{([^}]*)\}/);
      if (!beg || !/^[A-E]{1,5}$/.test(beg[1].trim())) return null;
      const ans = beg[1].trim();
      s = s.replace(/^\\begin\{djyproblem\}\[[^\]]*\]\{[^}]*\}/, '\\begin{djyproblem}');
      s = s.replace(/[ \t]*\\djyselectArea[ \t]*\n?/g, '');
      s = s.replace(/\\djy(?:oneLine|twoLine|fourLine)Option(?=\{)/g, '\\djyxx');
      s = s.replace(/[ \t]*\\tcblower[ \t]*\n?/g, '\n\n\\begin{djyjiexi}\n');
      if (/\\begin\{djyjiexi\}/.test(s) && !/\\end\{djyjiexi\}/.test(s)) {
        s = s.replace(/\\end\{djyproblem\}/, '\\end{djyjiexi}\n\\end{djyproblem}');
      }
      if (!/\\djykh\b/.test(s)) {
        const xx = findCmd(s, 'djyxx');
        if (xx.length) {
          const x = xx[0];
          const lineStart = s.lastIndexOf('\n', x.index - 1) + 1;
          const ind = indentOf(s, x.index);
          s = s.slice(0, lineStart) + ind + '\\djykh{' + ans + '}\n\n' + ind + s.slice(lineStart);
        } else {
          const pEnd = findEnv(s, 'djyproblem').ends[0];
          s = s.slice(0, pEnd.index) + '\t\\djykh{' + ans + '}\n\n' + s.slice(pEnd.index);
        }
      }
      return trimBlankRuns(s);
    },
  },
  {
    id: 'A01', run(s) {
      const p = findEnv(s, 'djyproblem');
      if (p.begins.length !== 1 || p.ends.length !== 1) return null;
      const inner = s.slice(p.begins[0].index, p.ends[0].end);
      return inner.trimEnd() + '\n';
    },
  },
  {
    id: 'A02', run(s) {
      return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '') + '\n';
    },
  },
  {
    id: 'A04', run(s) {
      // 仅处理 \par\hfill{\kaishu\small 【出处：X】} 与 \quad{}【X】 两类出处尾注
      const re = /[ \t]*\\par\\hfill\{\\kaishu\\small 【出处：([^】]+)】\}[ \t]*\r?\n?/g;
      let m, src = null;
      while ((m = re.exec(s))) { src = m[1].trim(); s = replaceRange(s, m.index, m.index + m[0].length, ''); }
      if (!src) return null;
      const label = '【' + src.replace(/^【|】$/g, '') + '】';
      const beg = s.match(/^\\begin\{djyproblem\}([^\n]*)/);
      if (!beg) return null;
      const oldOpt = beg[1].match(/^\s*\[([^\]]*)\]/);
      const opt = oldOpt ? oldOpt[1].trim() + label : label;
      s = s.replace(/^\\begin\{djyproblem\}[^\n]*/, '\\begin{djyproblem}[' + opt + ']');
      return trimBlankRuns(s);
    },
  },
  {
    id: 'A06', run(s) {
      const kh = findCmd(s, 'djykh');
      const hits = kh.filter(k => (k.args[0] || '').trim() === '');
      if (!hits.length) return null;
      for (const k of hits.reverse()) {
        const inner = s.slice(k.index, k.end).replace(/^(\\djykh(?:\s*\[[^\]]*\])?\s*)\{[^}]*\}/, '$1{答案}');
        s = replaceRange(s, k.index, k.end, inner);
      }
      return s;
    },
  },
  {
    id: 'A08', run(s) {
      const { c } = buildContext(Buffer.from(s));
      if (c.type !== 'fill') return null;
      const tk = findCmd(s, 'djytk');
      const items = c.env.enumerate.begins.length
        ? [...s.matchAll(/\\item\b/g)].map(m => ({ index: m.index, no: null }))
        : [];
      const enStart = c.env.enumerate.begins.length ? c.env.enumerate.begins[0].index : -1;
      const enEnd = c.env.enumerate.ends.length ? c.env.enumerate.ends[c.env.enumerate.ends.length - 1].index : -1;
      const byNo = new Map();
      for (const t of tk) {
        const a = (t.args[0] || '').trim().replace(/^~+|~+$/g, '').trim();
        if (!a || a === '答案') continue;
        let no = 0;
        if (enStart >= 0 && t.index > enStart && t.index < enEnd) {
          const before = items.filter(it => it.index < t.index && it.index > enStart);
          no = before.length;
        }
        byNo.set(no, [...(byNo.get(no) || []), a]);
      }
      if (!byNo.size) return null;
      const parts = [...byNo.entries()].sort((a, b) => a[0] - b[0]).map(([no, arr]) =>
        no > 0 ? `（${no}）${arr.join('；')}` : arr.join('；')
      );
      const answer = parts.join('；');
      for (const t of tk.reverse()) {
        const inner = s.slice(t.index, t.end).replace(/^(\\djytk(?:\s*\[[^\]]*\])?\s*)\{[\s\S]*\}/, '$1{答案}');
        s = replaceRange(s, t.index, t.end, inner);
      }
      const da = findCmd(s, 'djyda');
      if (da.length) {
        const d = da[0];
        s = replaceRange(s, d.index, d.end, '\\djyda{' + answer + '}');
      } else {
        // 替换后重新定位锚点，避免索引漂移
        const cur = buildContext(Buffer.from(s)).c;
        const jx = findEnv(s, 'djyjiexi');
        const enE = cur.env.enumerate.ends;
        const pEnd = findEnv(s, 'djyproblem').ends[0];
        const at = jx.begins.length ? jx.begins[0].index : (enE.length ? enE[enE.length - 1].end : (pEnd ? pEnd.index : s.length));
        const nl = at > 0 && s[at - 1] !== '\n' ? '\n' : '';
        const ins = nl + indentOf(s, at) + '\\djyda{' + answer + '}\n\n';
        s = s.slice(0, at) + ins + s.slice(at);
      }
      return trimBlankRuns(s);
    },
  },
  {
    id: 'A10', run(s) {
      const { c } = buildContext(Buffer.from(s));
      let changed = false;
      // 选择题删除多余 \djyda{}
      if (c.type === 'choice' && c.da.length) {
        for (const d of [...c.da].reverse()) {
          let a = d.index, b = d.end;
          while (a > 0 && s[a - 1] === ' ') a--;
          while (b < s.length && s[b] === '\n') b++;
          s = replaceRange(s, a, b, '');
        }
        changed = true;
      }
      // \djyda{} 位于 djyjiexi 之后：整块移到 \begin{djyjiexi} 之前
      const da = findCmd(s, 'djyda'), jx = findEnv(s, 'djyjiexi');
      if (da.length && jx.begins.length && da[0].index > jx.begins[0].index) {
        const d = da[0];
        const block = s.slice(d.index, d.end);
        let a = d.index, b = d.end;
        while (a > 0 && s[a - 1] === ' ') a--;
        if (b < s.length && s[b] === '\n') b++;
        s = replaceRange(s, a, b, '');
        const jb = findEnv(s, 'djyjiexi').begins[0].index;
        const at = s.lastIndexOf('\n', jb - 1) + 1;
        s = s.slice(0, at) + indentOf(s, jb) + block + '\n\n' + s.slice(at);
        changed = true;
      }
      // 移动后若留下空的 djyjiexi 环境，一并删除
      const jx2 = findEnv(s, 'djyjiexi');
      if (jx2.begins.length === 1 && jx2.ends.length === 1) {
        const inner = s.slice(jx2.begins[0].end, jx2.ends[0].index);
        if (inner.trim() === '') {
          let a = s.lastIndexOf('\n', jx2.begins[0].index - 1) + 1;
          let b = jx2.ends[0].end;
          if (s[b] === '\n') b++;
          s = replaceRange(s, a, b, '');
          changed = true;
        }
      }
      return changed ? trimBlankRuns(s) : null;
    },
  },
  {
    id: 'A12', run(s) {
      if (!/\\djyRomen\b|\\djyroman\b/.test(s)) return null;
      return s.replace(/\\djy(?:Romen|roman)(?![A-Za-z])/g, '\\djyRoman');
    },
  },
  {
    id: 'A13', run(s) {
      // 仅补插图块前后空行；插图位置搬移（选择题 41 处、计算题 88 处）涉及图与小问/选项对应关系，交人工逐题确认
      const { c } = buildContext(Buffer.from(s));
      if (c.type === 'choice' && c.hasMinipage) return null;
      const edits = [];
      for (const g of c.figs) {
        if (hasBlankAround(s, g.from, g.to)) continue;
        const a = s.slice(0, g.from).split('\n'), b = s.slice(g.to).split('\n');
        if ((a[a.length - 2] || '').trim() !== '') {
          const lineStart = s.lastIndexOf('\n', g.from - 1) + 1;
          edits.push({ at: lineStart, text: '\n' }); // 插在行首前，保留原缩进
        }
        if ((b[1] || '').trim() !== '') edits.push({ at: g.to, text: '\n' });
      }
      if (!edits.length) return null;
      for (const e of edits.sort((x, y) => y.at - x.at)) s = s.slice(0, e.at) + e.text + s.slice(e.at);
      return trimBlankRuns(s);
    },
  },
  {
    id: 'A14', run(s) {
      const { c } = buildContext(Buffer.from(s));
      if (c.type === 'choice' && c.hasMinipage) return null;
      const want = c.type === 'calc' ? 'flushright' : 'center';
      const other = want === 'center' ? 'flushright' : 'center';
      let changed = false;
      for (const g of [...c.figs].reverse()) {
        const block = s.slice(g.from, g.to);
        const opens = (block.match(new RegExp('\\\\begin\\{' + other + '\\}', 'g')) || []).length;
        if (opens !== 1) continue; // 多环境或嵌套交人工
        const fixed = block.replace(new RegExp('\\\\begin\\{' + other + '\\}', 'g'), '\\begin{' + want + '}')
          .replace(new RegExp('\\\\end\\{' + other + '\\}', 'g'), '\\end{' + want + '}');
        s = replaceRange(s, g.from, g.to, fixed);
        changed = true;
      }
      return changed ? s : null;
    },
  },
  {
    id: 'B01', run(s) {
      if (!/\$\$|\\[()]/.test(s)) return null;
      return s.replace(/\$\$[ \t]*\n([\s\S]*?)\n[ \t]*\$\$/g, '\\[\n$1\n\\]')
        .replace(/\\\(([\s\S]*?)\\\)/g, '$$$1$$');
    },
  },
  {
    id: 'B03', run(s) {
      const { c } = buildContext(Buffer.from(s));
      const re = /\\includegraphics(\[[^\]]*\])?\{/g;
      let m, changed = false, out = '';
      let last = 0;
      while ((m = re.exec(s))) {
        const opt = m[1] || '';
        if (/(?:^|,)\s*width\s*=\s*[\d.]+\s*cm\b/.test(opt.slice(1, -1))) continue;
        const insideFig = c.figs.some(g => m.index >= g.from && m.index <= g.to);
        if (!insideFig) continue;
        const newOpt = '[' + (opt.slice(1, -1).trim() ? opt.slice(1, -1).replace(/\s*$/, '') + ', ' : '') + 'width=5cm]';
        out += s.slice(last, m.index) + '\\includegraphics' + newOpt + '{';
        last = m.index + m[0].length;
        changed = true;
      }
      if (!changed) return null;
      return out + s.slice(last);
    },
  },
  {
    id: 'B05', run(s) {
      const { c } = buildContext(Buffer.from(s));
      const re = /([ \t]*)\\begin\{(center|flushright)\}[\s\S]*?\\end\{\2\}/g;
      let m, changed = false, out = '', last = 0;
      while ((m = re.exec(s))) {
        const block = m[0];
        const prevNl = s.lastIndexOf('\n', m.index - 1);
        const prevLineStart = s.lastIndexOf('\n', prevNl - 1) + 1;
        const prevLine = s.slice(prevLineStart, prevNl);
        if (/% >>> physics-bank figs:/.test(prevLine)) continue; // 已有 figs 注释包裹
        if (!/\\includegraphics\b/.test(block)) continue;
        const ind = m[1];
        const wrapped = '\n\n' + ind + '% >>> physics-bank figs:end\n' + block.trimEnd() + '\n' + ind + '% <<< physics-bank figs:end\n';
        out += s.slice(last, m.index) + wrapped;
        last = m.index + m[0].length;
        changed = true;
      }
      if (!changed) return null;
      return trimBlankRuns(out + s.slice(last));
    },
  },
  {
    id: 'C03', run(s) {
      if (!/% TODO:|% p0-verify/.test(s)) return null;
      return trimBlankRuns(s.replace(/^[ \t]*%(?: TODO:| p0-verify)[^\n]*\r?\n?/gm, ''));
    },
  },
];

/**
 * 写库流程收口：单题规范自检 + 无损自动修复。
 * 返回 { tex, changed, applied, warnings, specFixed, specWarnings }。
 * 任何异常都静默降级为「不修复 + 原检查结果」，绝不阻断写库。
 */
function summarizeWarnings(warnings, max = 3) {
  const list = Array.isArray(warnings) ? warnings : [];
  const head = list.slice(0, max).map((w) => `${w.id}：${w.message}`);
  return head.length ? `${head.join('；')}${list.length > max ? ` 等 ${list.length} 条` : ''}` : '';
}

function repairQtexText(raw, options = {}) {
  const levels = Array.isArray(options.levels) ? options.levels : ['A'];
  const original = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  const before = checkText(original);
  let s = original;
  const applied = [];
  try {
    for (let round = 0; round < 3; round++) {
      const hitIds = new Set(checkText(s).map((x) => x.id));
      let roundChanged = false;
      for (const fixer of FIXERS) {
        const gate = hitIds.has(fixer.id) || (fixer.id === 'C02' && hitIds.has('A04'));
        if (!gate) continue;
        try {
          const next = fixer.run(s);
          if (next && next !== s) { s = next; applied.push(fixer.id); roundChanged = true; }
        } catch { /* 单条修复算子异常跳过 */ }
      }
      if (!roundChanged) break;
    }
  } catch { s = original; applied.length = 0; }

  let warnings = before;
  if (s !== original) {
    try {
      const after = checkText(s);
      const a0 = before.filter((x) => x.level === 'A').length;
      const a1 = after.filter((x) => x.level === 'A').length;
      const b0 = before.filter((x) => x.level !== 'A').length;
      const b1 = after.filter((x) => x.level !== 'A').length;
      const autoIds = new Set(FIXERS.map((f) => f.id));
      const auto0 = before.filter((x) => autoIds.has(x.id)).length;
      const auto1 = after.filter((x) => autoIds.has(x.id)).length;
      // 护栏：A/BC 总数与可自动修复规则命中数均不得增加；允许「部分修复 + 剩余提示」
      if (a1 > a0 || b1 > b0 || auto1 > auto0) { s = original; applied.length = 0; warnings = before; }
      else warnings = after;
    } catch { s = original; applied.length = 0; warnings = before; }
  }
  const specWarnings = warnings
    .filter((w) => levels.includes(w.level))
    .map((w) => ({ id: w.id, level: w.level, line: lineOf(s, w.index), message: w.message, fix: w.fix, snippet: snippet(s, w.index) }));
  return {
    tex: s,
    changed: s !== original,
    applied,
    warnings: specWarnings,
    specFixed: applied.length,
    specWarnings,
    specNotice: summarizeWarnings(specWarnings),
  };
}

module.exports = {
  DEFAULT_BANK, OPTION_ALIASES, BAD_ROMAN,
  lineOf, snippet, bracedArg, isInComment, findCmd, findEnv,
  figBlocks, hasBlankAround, classify, isLetters, isSourceOpt,
  RULES, FIXERS, buildContext, checkText, repairQtexText, summarizeWarnings,
};
