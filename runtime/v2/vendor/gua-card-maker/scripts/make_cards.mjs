#!/usr/bin/env node
/**
 * 一题一卡批量出卡器（gua-card-maker skill 版）
 *
 *   node scripts/make_cards.mjs --ids PHY-2026-4122,PHY-2026-3499
 *   node scripts/make_cards.mjs --source "原子复习卷（2）" --limit 5
 *   node scripts/make_cards.mjs --ids PHY-2026-4122 --answer        # 答案版（教研用）
 *   node scripts/make_cards.mjs --ids PHY-2026-4122 --force-next    # 强制另起答题页
 *   node scripts/make_cards.mjs --track 竞赛 --type 计算题 --limit 10 --out ./出卡-试印
 *
 * 可调参数：--min-answer 30（同页至少留多少 mm 才画答区；3cm≈3 行）
 *          --answer-pages 0（0=半页规则自动；1/2… 强制追加 N 张整页答区）、--start 1、--out 目录
 *          --points / --minutes / --answer-pages 可传逗号表（按 --ids 顺序逐题取值）：
 *              --ids A,B,C --points 16,14,8 --minutes 18,15,10 --answer-pages 1,1,0
 *          --points 不传时，自动从题面「（20分）」取分值填卡头
 * 环境变量：BANK_ROOT（题库根，默认 ~/Documents/物理题库/physics-bank）
 *          GUA_TEMPLATE（gua 模板目录）、GUA_CARD_OUT（产物根，默认当前目录）
 * 产物：<out>/cards/*.pdf、合集 PDF、report.md / report.json（每题落几页、判定结果）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = process.env.HOME;
// skill 自带 cls/ 与 scripts/，题库与 gua 模板仍取用户既有资产（可用环境变量覆盖）
const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLS_DIR = path.join(SKILL_DIR, 'cls');
const BANK = process.env.BANK_ROOT || process.env.PHYSICS_BANK_ROOT || '';
if (!BANK) {
    console.error('需要环境变量 BANK_ROOT 或 PHYSICS_BANK_ROOT 指定题库根（不再内置默认路径）');
    process.exit(2);
}
const TEMPLATE = process.env.GUA_TEMPLATE || path.join(HOME, 'Documents/gua/Latex模板/gua的模板');

// ---------------- 参数 ----------------
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes('--' + name);

const ids = [...new Set((arg('ids', '') || '').split(',').map((s) => s.trim()).filter(Boolean))];
const CARD_BATCH_LIMIT = 100;
if (ids.length > CARD_BATCH_LIMIT) {
  console.error(`单批答题卡最多 ${CARD_BATCH_LIMIT} 题，当前 ${ids.length} 题（超出 ${ids.length - CARD_BATCH_LIMIT} 题），不会自动分批。`);
  process.exit(1);
}
const source = arg('source', '');
const track = arg('track', '竞赛');
const type = arg('type', '计算题');
const limit = +arg('limit', 0);
const startNo = +arg('start', 1);
const minAnswer = +arg('min-answer', 30);      // 同页至少留多少 mm 才画答区
// 2026-11-16 D35：门槛 90 → 30。实测 4334 题面页还剩 76mm 却整块留白推给整页，
// 学生看到的就是一页白纸。只要底部有 3cm（≈3 行）就在题面页画答区。
// （D32 曾因 56mm 太挤提到 90mm；真正的症结是「追加页学生不翻」，靠同页答区解决。）
const answerPages = arg('answer-pages', '0');  // 0 = 半页规则自动；1/2… = 强制追加 N 张整页答区（可传逗号表）
const answerMode = flag('answer');
const forceNext = flag('force-next');
if (answerMode && forceNext) {
  console.error('答案版（--answer）与强制另起整页答题区（--force-next）互斥，不能同时启用。');
  process.exit(1);
}
// 逗号表按题序逐题取；只有一个值时就整批统一（向后兼容）
const perItem = (v, i) => {
  const parts = String(v).split(',').map((x) => x.trim());
  if (parts.length <= 1) return parts[0] ?? '';
  return parts[i] ?? '';
};
// 学号填涂区出现范围：first（默认，只第 1 题）/ all（每题都印）/ none（都不印）
const idGrid = arg('id-grid', answerMode ? 'none' : 'first');
const now = new Date();
const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
// 产物默认落在「当前目录/出卡-<时间戳>」，可用 --out 或 GUA_CARD_OUT 指定
const batch = arg('out', path.join(process.env.GUA_CARD_OUT || path.resolve('.'), `出卡-${stamp}`));
const title = arg('title', path.basename(batch));

const TEXINPUTS = `.:${CLS_DIR}//:${TEMPLATE}//:`;
const env = { ...process.env, TEXINPUTS };

// ---------------- 题库索引 ----------------
const indexFile = path.join(BANK, 'index.json');
if (!fs.existsSync(indexFile)) {
  console.error(`找不到题库索引：${indexFile}\n可用 BANK_ROOT 环境变量指定题库根目录。`);
  process.exit(1);
}
const all = JSON.parse(fs.readFileSync(indexFile, 'utf8')).items;
let queue = all;
if (ids.length) queue = ids.map((id) => all.find((r) => r.id === id)).filter(Boolean);
else {
  queue = all.filter((r) => r.track === track && (!type || r.type === type));
  if (source) queue = queue.filter((r) => (r.source || '').includes(source));
}
if (limit > 0) queue = queue.slice(0, limit);
if (!queue.length) {
  console.error('没有匹配到题目。');
  process.exit(1);
}

/**
 * 题库题面清洗（只改生成副本，题库源文件不动）
 *
 * 1. \djydatiqu[...]{-1} 是 gua 模板自带的「答题区」命令，-1 表示自动延展到页面底部。
 *    题库导出把它连同配图一起塞进了题面，会让每道题都撑满一整页、跨页判定全部误判。
 *    题卡自己画答题区（网格 + 坐标登记），所以这里把它剥掉，只保留它的内容（配图）。
 * 2. 部分题把 \includegraphics 包在 tabular 单元格里，外面套了 center，会报 LR mode 错误，
 *    在副本里一并剥掉。
 */
const readBracket = (tex, i, open, close) => {
  // tex[i] === open，返回配平后的结束下标（指向 close 之后）
  let depth = 0;
  for (let j = i; j < tex.length; j++) {
    if (tex[j] === '\\') { j++; continue; }
    if (tex[j] === open) depth++;
    else if (tex[j] === close) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return -1;
};

const stripDatiqu = (tex) => {
  let out = '';
  let i = 0;
  let removed = 0;
  while (i < tex.length) {
    const k = tex.indexOf('\\djydatiqu', i);
    if (k < 0) { out += tex.slice(i); break; }
    out += tex.slice(i, k);
    let j = k + '\\djydatiqu'.length;
    // 跳过空白
    const skipWs = (p) => { while (p < tex.length && /\s/.test(tex[p])) p++; return p; };
    j = skipWs(j);
    let optStart = -1, optEnd = -1;
    if (tex[j] === '[') {
      optStart = j;
      optEnd = readBracket(tex, j, '[', ']');
      if (optEnd < 0) { out += tex.slice(k); break; }
      j = skipWs(optEnd);
    }
    let argEnd = -1;
    if (tex[j] === '{') {
      argEnd = readBracket(tex, j, '{', '}');
      if (argEnd < 0) { out += tex.slice(k); break; }
    }
    if (argEnd < 0) { out += tex[k]; i = k + 1; continue; }
    // 保留可选参数（配图）里的内容，去掉外层答题区
    if (optStart >= 0) out += tex.slice(optStart + 1, optEnd - 1);
    removed++;
    i = argEnd;
  }
  return { tex: out, removed };
};

const sanitize = (input, opts = {}) => {
  let tex = input;
  let removed = 0;
  const r1 = stripDatiqu(tex);
  tex = r1.tex;
  removed += r1.removed;
  // tabular 单元格里的 center
  const b = tex.indexOf('\\begin{tabular}');
  if (b >= 0) {
    const e = tex.lastIndexOf('\\end{tabular}');
    if (e > b) {
      const body = tex.slice(b, e);
      const cleaned = (body.match(/\\begin\{center\}/g) || []).length;
      if (cleaned) {
        const fixed = body.replace(/\\begin\{center\}/g, '').replace(/\\end\{center\}/g, '');
        tex = tex.slice(0, b) + fixed + tex.slice(e);
        removed += cleaned;
      }
    }
  }
  // 题面首行是题库导出的标题行「[（20分）《新概念电磁学》习题1-26]」，
  // 紧跟 \begin{djyproblem} 时会被 LaTeX 吃成**可选参数**，渲染成「11．(20 分) 标题」。
  // 卡头已经印「· 16 分 ·」，这里的分数纯属重复 → 只剥「（N分）」，标题文字保留。
  // 卡头没传分值时不剥（否则分值信息就丢了，见 --points）。
  if (opts.stripScore !== false) {
    const before = tex;
    tex = tex.replace(/(\\begin\{djyproblem\}\s*\[\s*)（\s*\d+\s*分\s*）\s*/g, '$1');
    tex = tex.replace(/(\\begin\{djyproblem\}\s*)\[\s*\]/g, '$1');   // 剥空的方括号
    tex = tex.replace(/(\\begin\{djyproblem\}(?:\[[^\]]*\])?\s*)（\s*\d+\s*分\s*）/g, '$1');
    if (tex !== before) removed += 1;
  }
  const mf = fixMultiFigTables(tex);
  tex = mf.tex;
  removed += mf.fixed + mf.breaks;
  return { tex, cleaned: removed };
};

const esc = (s) => String(s || '').replace(/([{}%#$&_])/g, '\\$1');

// 题库题面普遍带「（20分）」标注。--points 没传时用它填卡头，免得卡头空着、
// 而题面里的分值又被剥掉（那样分值就彻底消失了）。
const readScore = (tex) => {
  const m = String(tex).match(/[（(]\s*(\d+)\s*分\s*[）)]/);
  return m ? m[1] : '';
};

/**
 * 并排多图：tabular 单元格里的 \includegraphics 会各自撑到 0.72\linewidth
 * （max width 是相对 \linewidth 算的，而 tabular 单元格**不改变** \linewidth），
 * 三张并排实测溢出 256pt。
 * 这里在每个「含 ≥2 张图的 tabular」前把 \CardImgMaxW 局部压到「版心 / 图数」。
 * 用分组 {…} 限定作用域，不影响该题其它单图。
 */
const fixMultiFigTables = (tex) => {
  let out = '';
  let i = 0;
  let fixed = 0;
  let breaks = 0;
  const END = '\\end{tabular}';
  // 段首 `\\`（题库图注写法「\end{center}」后接「\\ (a)」或「\\」换行「(a)」）→ `\par{}`。
  // 只处理「`\\` 独占一行、下一行以 `(` 开头」的情形；tabular 内的行分隔那行通常含 `&`，跳过。
  const strayBreak = (seg) => seg.replace(/^[ \t]*\\\\[ \t]*\n?([ \t]*\([^\n]*)/gm, (m, next) => {
    if (next.includes('&')) return m;
    breaks++;
    return '\\par{}\n' + next;
  });
  while (i < tex.length) {
    const b = tex.indexOf('\\begin{tabular}', i);
    if (b < 0) { out += strayBreak(tex.slice(i)); break; }
    const e = tex.indexOf(END, b);
    if (e < 0) { out += strayBreak(tex.slice(i)); break; }
    // 列格式：[pos]{cols}
    let p = b + '\\begin{tabular}'.length;
    const opt = tex.slice(p).match(/^\s*(?:\[[^\]]*\])?\s*/);
    p += opt[0].length;
    let depth = 0;
    let colEnd = -1;
    for (let j = p; j < tex.length; j++) {
      if (tex[j] === '\\') { j++; continue; }
      if (tex[j] === '{') depth++;
      else if (tex[j] === '}') { depth--; if (!depth) { colEnd = j; break; } }
    }
    const block = tex.slice(b, e + END.length);
    if (colEnd > 0) {
      const nCols = (tex.slice(p + 1, colEnd).match(/[clrmbpX]/g) || []).length || 1;
      const nImg = (block.match(/\\includegraphics/g) || []).length;
      if (nImg >= 2 && nCols >= 2) {
        const n = Math.max(nCols, nImg);
        out += strayBreak(tex.slice(i, b));
        // −5mm：留给 tabcolsep（每列左右各 1 个，默认 6pt）与舍入，实测 −2mm 仍溢 19pt
        out += `{\\setlength{\\CardImgMaxW}{\\dimexpr\\linewidth/${n}-5mm\\relax}%\n`;
        out += block + '}\n';
        fixed++;
        i = e + END.length;
        continue;
      }
    }
    out += strayBreak(tex.slice(i, b)) + block;
    i = e + END.length;
  }
  return { tex: out, fixed, breaks };
};

fs.mkdirSync(path.join(batch, 'cards'), { recursive: true });

// ---------------- 逐张出卡 ----------------
const results = [];
queue.forEach((r, i) => {
  const no = startNo + i;
  const dir = path.join(BANK, 'bank', r.id);
  const qtex = path.join(dir, 'q.tex');
  if (!fs.existsSync(qtex)) {
    results.push({ id: r.id, no, error: 'q.tex 缺失' });
    return;
  }
  // 卡头有分值才剥题面分值（否则分值就没人印了）。分值来源：--points > 题面「（N分）」
  const raw = fs.readFileSync(qtex, 'utf8');
  const pts = perItem(arg('points', ''), i) || readScore(raw);
  const { tex: body, cleaned } = sanitize(raw, { stripScore: !!pts });
  const name = `card-${String(no).padStart(2, '0')}-${r.id}`;
  const bodyFile = path.join(batch, 'cards', name + '-body.tex');
  fs.writeFileSync(bodyFile, body);

  const cmd = answerMode ? '\\CardQuestionOnly' : forceNext ? '\\CardQuestionNL' : '\\CardQuestion';
  const cls = answerMode ? '\\documentclass[printanswer]{guaCard}' : '\\documentclass{guaCard}';
  // 每题单独编译 → 每个 PDF 都是"第 1 页"，cls 内的文档计数器帮不上忙，
  // 必须由脚本按题序决定这一张印不印填涂区
  const wantGrid = idGrid === 'all' || (idGrid === 'first' && i === 0);
  const gridPreamble = wantGrid ? '' : '\n\\CardIDGridOff';
  const tex = `%% ${r.id}｜${r.source || ''}｜${r.type}｜${r.track}
%% 由 make_cards.mjs 生成于 ${new Date().toISOString()}
${cls}
\\graphicspath{{${dir}/}}
\\setlength{\\CardMinAnswer}{${minAnswer}mm}
\\CardAnswerPages=${Number(perItem(answerPages, i)) || 0}${gridPreamble}
\\begin{document}

\\CardSetup{
  no=${no},
  id=${r.id},
  source={${esc(r.source)}},
  points={${pts}},
  minutes={${perItem(arg('minutes', ''), i)}},
  stage=物理${esc(r.track)},
  type=${esc(r.type)}
}

${cmd}{%
  \\input{${path.join(batch, 'cards', name + '-body.tex')}}%
}

\\end{document}
`;
  const texFile = path.join(batch, 'cards', name + '.tex');
  fs.writeFileSync(texFile, tex);

  const aux = path.join(batch, 'cards', name + '.aux');
  if (fs.existsSync(aux)) fs.unlinkSync(aux);
  let stdout = '';
  for (let pass = 0; pass < 2; pass++) {
    try {
      stdout += execFileSync('xelatex', ['-interaction=nonstopmode', `-output-directory=${path.join(batch, 'cards')}`, texFile], {
        env,
        stdio: 'pipe',
        timeout: 180000,
      });
    } catch (e) {
      stdout += String(e.stdout || '') + String(e.stderr || '');
    }
  }
  const logFile = path.join(batch, 'cards', name + '.log');
  // \typeout 超过 79 字符会被折断，先把换行全部粘掉再匹配
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'latin1').replace(/\s*\n\s*/g, '') : '';
  const m = log.match(/CARD id=(\S+) no=(\S+) mode=(\w+) pages=(\d+)/);
  const mn = log.match(/CARDNUM body=([-\d.]+)pt ans=([-\d.]+)pt rest=([-\d.]+)pt bp=(\d+) ap=(\d+)/);
  const pages = (log.match(/Output written on .*?\((\d+) pages?\)/) || [])[1];
  const err = (log.match(/! .*?(?= \S*\s|$)/) || [''])[0].slice(0, 90);
  const pdf = path.join(batch, 'cards', name + '.pdf');

  results.push({
    id: r.id,
    no,
    source: r.source || '',
    nItem: (body.match(/\\item/g) || []).length || 1,
    mode: m ? m[3] : '编译失败',
    bodyPt: mn ? +mn[1] : null,
    ansPt: mn ? +mn[2] : null,
    restPt: mn ? +mn[3] : null,
    bodyPages: mn ? +mn[4] : 0,
    ansPages: mn ? +mn[5] : 0,
    pages: pages ? +pages : 0,
    cleaned,
    pdf: fs.existsSync(pdf) ? path.relative(batch, pdf) : '',
    error: fs.existsSync(pdf) ? '' : err || '未生成 PDF',
  });
  const rr = results[results.length - 1];
  console.log(
    `第 ${String(no).padStart(2)} 题 ${r.id}  ${String(rr.mode).padEnd(10)} ${String(rr.pages)} 页` +
    (rr.error ? `  ✗ ${rr.error}` : '')
  );
});

// ---------------- 汇总 ----------------
const ok = results.filter((r) => r.pages > 0 && !r.error);
const dist = results.reduce((m, r) => ((m[r.mode] = (m[r.mode] || 0) + 1), m), {});

const md = [
  `# 一题一卡 · ${title}`,
  '',
  `生成时间：${new Date().toLocaleString('zh-CN')}　题库：\`${BANK}\``,
  `筛选：${ids.length ? '指定题号 ' + ids.length + ' 个' : `赛道 ${track}${type ? ` / ${type}` : ''}${source ? ` / 来源含「${source}」` : ''}`}　` +
    `${answerMode ? '**答案版**' : forceNext ? '强制另页' : '学生版（自动判定）'}　` +
    `同页答区门槛 ${minAnswer}mm　追加整页 ${
      String(answerPages).includes(',') ? '逐题 ' + answerPages
        : +answerPages === 0 ? '半页规则自动' : '强制 ' + answerPages + ' 页'
    }`,
  '',
  '| 题号 | 题库 ID | 来源 | 小问 | 判定 | 题面高 | 剩余 | 答区高 | 追加页 | 总页 |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...results.map(
    (r) =>
      `| ${r.no} | ${r.id} | ${r.source} | ${r.nItem} | ${r.mode} | ` +
      `${r.bodyPt ? (r.bodyPt / 2.845).toFixed(0) + 'mm' : '—'} | ` +
      `${r.restPt != null ? (r.restPt / 2.845).toFixed(0) + 'mm' : '—'} | ` +
      `${r.ansPt ? (r.ansPt / 2.845).toFixed(0) + 'mm' : '—'} | ` +
      `${r.ansPages != null ? r.ansPages : '—'} | ${r.pages || '✗'} |`
  ),
  '',
  `合计 ${results.length} 张，成功 ${ok.length} 张，总页数 ${ok.reduce((s, r) => s + r.pages, 0)} 页。`,
  '',
  '判定说明：`same` 剩余 ≥ 半页，同页画完答区、不追加页；`split` 剩余 < 半页但 ≥ 门槛，同页画一块并追加 1 整页；`next` 剩余 < 门槛，答区整页另起；`multipage` 题面本身跨页。',
  `答题页策略：${answerPages === 0 ? '末页剩余 ≥ 半页（约 102mm）不追加答题页，不足半页追加 1 张整页；' : `强制追加 ${answerPages} 张整页；`}` +
    `剩余 ≥ ${minAnswer}mm 时同页也画一块答区。`,
].join('\n');
fs.writeFileSync(path.join(batch, 'report.md'), md);
fs.writeFileSync(path.join(batch, 'report.json'), JSON.stringify({ title, results }, null, 2));

// 合并成一个 PDF，方便整批打印
const pdfs = ok.map((r) => path.join(batch, r.pdf));
if (pdfs.length > 1) {
  const merged = path.join(batch, `${path.basename(batch)}.pdf`);
  try {
    execFileSync(
      process.env.PYTHON || path.join(HOME, '.workbuddy/binaries/python/envs/default/bin/python'),
      [path.join(SKILL_DIR, 'scripts/merge_pdf.py'), merged, ...pdfs],
      { stdio: 'pipe' }
    );
    console.log(`\n合集：${merged}`);
  } catch (e) {
    console.log(`\n（合集未生成，可单独使用 cards/ 下的 PDF）`);
  }
}

console.log(`判定分布：${JSON.stringify(dist)}`);
console.log(`报告：${path.join(batch, 'report.md')}`);
