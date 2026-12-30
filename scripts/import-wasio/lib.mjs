/**
 * Wasio → physics-bank v3 转换库（单文件，无第三方依赖）
 *
 * 只做机械转换：
 *   - 题干 Markdown → gua q.tex 正文（段落 / \[…\] / enumerate / \textbf）
 *   - 答案 → \djyda{…}；解析 → \begin{djyjiexi}…\end{djyjiexi}
 *   - 题图 → fig/qN.ext（题图统一移到题末 flushright，符合规范 A13/A14）
 *   - 解析图 → fig/aN.ext（v3 解析区暂不渲染图片，正文留「［解析图 N］」占位）
 *   - 考点 → knowledge（library=wasio）+ 知识点库 knowledge-wasio.json
 *
 * 不做的事：不解题、不改语义、不猜 OCR 错误（只记录告警）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/* ------------------------------------------------------------------ */
/* 文本与数学切分                                                       */
/* ------------------------------------------------------------------ */

/** 单行图注：一行里可能并排多个「力图 6.2.1 力图 6.2.2」。 */
const CAPTION_RE = /^(?:力图\s*\d+(?:\.\d+)*\s*)+$/;

/** 题干尾部夹带的「【分析】/【解】」段：属于解析，不属于题面。 */
const DETAIL_SPLIT_RE = /【\s*(?:分析|解)\s*】/;

/**
 * 把 content 拆成「题面」与「夹带的解析段」。
 * 上游有 9 题把【分析】甚至【解】直接写进了 content 末尾，解析字段反而是【解】。
 * @returns {{stem:string, detail:string}} detail 为空串表示没有夹带。
 */
export function splitContentAnalysis(md) {
    const text = String(md ?? '');
    const m = DETAIL_SPLIT_RE.exec(text);
    if (m === null) return { stem: text, detail: '' };
    return { stem: text.slice(0, m.index), detail: text.slice(m.index) };
}

/** 去掉 Markdown 图片引用（保留其余文字）。 */
export function stripMarkdownImages(md) {
    return String(md ?? '').replace(/!\[[^\]]*\]\([^)]+\)/g, '');
}

/** 去掉 Markdown 引用块前缀「> 」（上游答案/解析整段被包成 blockquote，首行常带「> 」）。 */
export function stripBlockquote(md) {
    return String(md ?? '').replace(/^[ \t]*>[ \t]?/gm, '');
}


const ESCAPE_MAP = {
    '&': '\\&',
    '%': '\\%',
    '$': '\\$',
    '#': '\\#',
    '_': '\\_',
    '{': '\\{',
    '}': '\\}',
    '~': '\\textasciitilde{}',
    '^': '\\textasciicircum{}'
};

/** 转义正文片段（不含占位符）。 */
function escChunk(s) {
    let out = '';
    for (const ch of s) {
        if (ch === '\\') out += '\\textbackslash{}';
        else if (ch in ESCAPE_MAP) out += ESCAPE_MAP[ch];
        else out += ch;
    }
    return out;
}

/** 转义并把占位符 \u0001X<n>\u0001 原样恢复。 */
function escKeepTokens(s) {
    let out = '';
    const re = /\u0001([DMI])(\d+)\u0001/g;
    let last = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
        out += escChunk(s.slice(last, m.index));
        out += m[0];
        last = m.index + m[0].length;
    }
    out += escChunk(s.slice(last));
    return out;
}

/** 把 `**粗体**` 转成 \textbf{…}，其余转义。输入可含占位符。 */
function inlineToTex(block) {
    const parts = block.split(/(\*\*[^*\n]+\*\*)/);
    return parts.map((seg) => {
        if (/^\*\*[^*\n]+\*\*$/.test(seg)) return `\\textbf{${escKeepTokens(seg.slice(2, -2))}}`;
        return escKeepTokens(seg);
    }).join('');
}

/** 修复 OCR 里 `\tag(1)` 这种缺花括号写法 → `\tag{1}`。 */
function fixTag(text) {
    return text.replace(/\\tag\s*\(([^()]+)\)/g, '\\tag{$1}');
}

/** amsmath 不允许 \tag 出现在 aligned 内部：把 aligned 末尾的 \tag{n} 移到 \end{aligned} 之后。 */
function fixAlignedTag(text) {
    return text.replace(/\\begin\{aligned\}([\s\S]*?)\\end\{aligned\}/g, (whole, inner) => {
        const trimmed = inner.trim();
        const m = /\\tag\*?\{[^{}]*\}\s*$/.exec(trimmed);
        if (m === null) return whole;
        const body = trimmed.slice(0, trimmed.length - m[0].length).replace(/\s+$/, '');
        return `\\begin{aligned}${body}\\end{aligned}${m[0]}`;
    });
}

/** 取第一个匹配的「力图 a.b.c」编号，用于推出题号/章号。 */
export function figureNumbering(text) {
    const m = /力图\s*(\d+)\.(\d+)\.(\d+)/.exec(text);
    if (m === null) return null;
    return { chapter: Number(m[1]), problem: Number(m[2]), sub: Number(m[3]) };
}

/**
 * 正文（题干/解析/答案）里对原书图号的句内引用统一去编号：
 *   「如力图 6.3.1 所示」→「如图所示」；「如力图 6.15.1(b) 所示」→「如图(b)所示」
 *   「在力图 6.4.2 中」→「在图中」；「如力图6.16.3中的曲线所示」→「如图中曲线所示」
 *   「规定如力图6.11.1的水平向右」→「规定如图中水平向右」
 *   「(见力图6.2.1)」→「(见图)」；「如力图6.14.1～力图6.14.4所示」→「如图所示」
 *   「将力图6.2.1画成力图6.2.3」→「将图改画成另一图」
 * 同时把「力表 6.10.1」这类原书表号一并去掉（「如下表…」/表题前缀）。
 * 必须在图注行（独立「力图6.2.1」行）已被删除之后调用。
 */
export function rewriteFigureRefs(md) {
    let out = String(md ?? '');
    // 表图并列引用：「如力表6.10.1及力图6.10.2所示」→「如下表及图所示」
    out = out.replace(/(?:如\s*)?力表\s*\d+(?:\.\d+)+\s*(?:及|和|与)\s*力图\s*\d+(?:\.\d+)+(?:\s*\([a-zA-Z]\))?\s*所示/g, '如下表及图所示');
    // 表题行首的「力表 6.10.1 」前缀去掉（保留后面的「数据表(以 g 为单位)」）
    out = out.replace(/(^|\n)[ \t]*力表\s*\d+(?:\.\d+)+[ \t]*/g, '$1');
    // 其余「力表 6.10.1」→「表」
    out = out.replace(/力表\s*\d+(?:\.\d+)+/g, '表');
    // 范围引用：「如力图6.14.1～力图6.14.4所示」→「如图所示」
    out = out.replace(/(?:如\s*)?力图\s*\d+(?:\.\d+)+(?:\([a-zA-Z]\))?\s*[～~—–\-至到]\s*(?:力图\s*)?\d+(?:\.\d+)+(?:\s*\([a-zA-Z]\))?\s*所示/g, '如图所示');
    // 「将/把力图A画成力图B」→「将图改画成另一图」（保语义、去编号）
    out = out.replace(/(将|把)\s*力图\s*\d+(?:\.\d+)+(?:\([a-zA-Z]\))?\s*(改?画成|改画为|画为)\s*力图\s*\d+(?:\.\d+)+(?:\([a-zA-Z]\))?/g, '$1图$2另一图');
    // 「…画成力图B」（主语不是紧邻的将/把，如「把图中的薄圆片画成力图6.2.4」）→「…画成另一图」
    out = out.replace(/(改?画成|改画为|画为)\s*力图\s*\d+(?:\.\d+)+(?:\([a-zA-Z]\))?/g, '$1另一图');
    // 「如力图X所示」「力图X所示」→「如图所示」（有子图号保留：如图(b)所示）
    out = out.replace(/(?:如\s*)?力图\s*\d+(?:\.\d+)+(?:\(([a-zA-Z])\))?\s*所示/g, (_w, sub) => (sub ? `如图(${sub})所示` : '如图所示'));
    // 「(如)力图X中(的)」→「(如)图[sub]中/的」（如力图6.16.3中的曲线所示 → 如图中的曲线所示）
    out = out.replace(/(如\s*)?力图\s*\d+(?:\.\d+)+(?:\(([a-zA-Z])\))?\s*中(的)?/g, (_w, ru, sub, de) => `${ru ? '如' : ''}图${sub ? `(${sub})` : ''}${de ? '中的' : '中'}`);
    // 「(如)力图X的」→「(如)图[sub]中」（如力图6.11.1的水平向右 → 如图中水平向右）
    out = out.replace(/(如\s*)?力图\s*\d+(?:\.\d+)+(?:\(([a-zA-Z])\))?\s*的/g, (_w, ru, sub) => `${ru ? '如' : ''}图${sub ? `(${sub})` : ''}中`);
    // 兜底：其余「力图X」→「图」（含子图号）
    out = out.replace(/力图\s*\d+(?:\.\d+)+(?:\(([a-zA-Z])\))?/g, (_w, sub) => (sub ? `图(${sub})` : '图'));
    // 源头偶见省掉「力」的写法：「如图 6.25.1 所示」/「图 6.25.1」
    out = out.replace(/(?:如\s*)?图\s*\d+(?:\.\d+){2}\s*所示/g, '如图所示');
    out = out.replace(/图\s*\d+(?:\.\d+){2}/g, '图');
    return out;
}

/* ------------------------------------------------------------------ */
/* 题干转换                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {string} md 上游 content（Markdown）
 * @returns {{bodyTex:string, figures:string[], captions:string[], warnings:string[]}}
 */
export function convertContent(md) {
    const warnings = [];
    let text = stripBlockquote(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ');

    // 1) 行间公式 → 占位
    const displayTokens = [];
    text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_w, inner) => {
        displayTokens.push(fixAlignedTag(fixTag(inner)));
        return `\n\n\u0001D${displayTokens.length - 1}\u0001\n\n`;
    });

    // 2) 图片 → 占位
    const imagePaths = [];
    const imageTokens = [];
    text = text.replace(/!\[[^\]]*\]\(([^)]+)\)/g, (_w, src) => {
        const clean = src.trim();
        imagePaths.push(clean);
        imageTokens.push(clean);
        return ` \u0001I${imagePaths.length - 1}\u0001 `;
    });

    // 3) 删图注行（「力图6.2.1」这类独立行），记下来按顺序与图片配对
    const captions = [];
    text = text.split('\n').filter((line) => {
        const m = CAPTION_RE.exec(line.trim());
        if (m !== null) {
            captions.push(m[0].trim());
            return false;
        }
        return true;
    }).join('\n');

    // 4) 行内公式（未被占位吃掉的）→ 占位
    const inlineTokens = [];
    const pushMath = (inner) => {
        inlineTokens.push(inner);
        return `\u0001M${inlineTokens.length - 1}\u0001`;
    };
    text = text.replace(/\$([^$\n]+?)\$/g, (_w, inner) => pushMath(inner));

    // 5) 正文中的原书图号引用统一改写（图注行已在上一步删除）
    text = rewriteFigureRefs(text);

    const restore = (s) => s
        .replace(/\u0001D(\d+)\u0001/g, (_w, i) => `\n\n\\[ ${displayTokens[Number(i)].trim()} \\]\n\n`)
        .replace(/\u0001M(\d+)\u0001/g, (_w, i) => `$${inlineTokens[Number(i)].trim()}$`)
        .replace(/\u0001I(\d+)\u0001/g, '');

    // 5) 分块
    const blocks = text.split(/\n\s*\n/).map((b) => b.replace(/^[ \t]+|[ \t]+$/gm, '')).filter((b) => b.trim() !== '');

    const parts = [];
    let pendingItems = null;
    let pendingStart = 0;

    const flushItems = () => {
        if (pendingItems === null) return;
        const numeric = pendingItems.every((it, idx) => it.num === pendingStart + idx);
        if (pendingItems.length >= 2 && pendingStart === 1 && numeric) {
            parts.push(`\\begin{enumerate}\n${pendingItems.map((it) => `\t\\item ${restore(inlineToTex(it.text))}`).join('\n')}\n\\end{enumerate}`);
        } else {
            for (const it of pendingItems) {
                parts.push(restore(inlineToTex(`${it.num}. ${it.text}`)));
            }
        }
        pendingItems = null;
    };

    for (const block of blocks) {
        // 纯公式块
        if (/^\u0001D\d+\u0001$/.test(block)) {
            flushItems();
            parts.push(restore(block));
            continue;
        }
        // 含图片占位：记录顺序后去掉
        if (/\u0001I\d+\u0001/.test(block)) {
            flushItems();
            const rest = block.replace(/\u0001I\d+\u0001/g, '').trim();
            // 段内残留文字（图与文字同块）：照常作为段落保留
            if (rest !== '') parts.push(restore(inlineToTex(rest)));
            continue;
        }
        // 编号小问（整块都是 `N. …` 行）
        const lines = block.split('\n').map((l) => l.trim()).filter((l) => l !== '');
        const numbered = lines.every((l) => /^\d+[.、]\s+/.test(l));
        if (numbered) {
            const items = lines.map((l) => {
                const m = /^(\d+)[.、]\s+(.*)$/.exec(l);
                return { num: Number(m[1]), text: m[2] };
            });
            if (pendingItems === null) {
                pendingItems = items;
                pendingStart = items[0].num;
            } else {
                pendingItems.push(...items);
            }
            continue;
        }
        flushItems();
        for (const it of parseBlockText(block)) parts.push(it);
    }
    flushItems();

    function parseBlockText(block) {
        const content = restore(inlineToTex(block));
        if (content.trim() === '') return [];
        return [content];
    }

    // 6) 图注与图片配对
    const figures = [];
    const useCaptions = captions.length === imagePaths.length;
    if (captions.length > 0 && imagePaths.length > 0 && !useCaptions) {
        warnings.push(`CAPTION-MISMATCH: captions=${captions.length} images=${imagePaths.length}`);
    }
    imagePaths.forEach((src, idx) => {
        figures.push({ src, caption: useCaptions ? captions[idx] : '' });
    });
    if (imagePaths.length === 0 && captions.length > 0) {
        // 只有图注没有图：把图注文本放回正文（保留信息）
        parts.push(captions.map((c) => escChunk(c)).join('  '));
    }

    return { bodyTex: parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(), figures, captions, warnings };
}

/* ------------------------------------------------------------------ */
/* 答案 / 解析转换                                                      */
/* ------------------------------------------------------------------ */

/**
 * HTML 表格 → LaTeX tabular（中心环境）。
 * 单元格里的 `$…$` 已在全局行内公式token化阶段替换成 `\u0001M<n>\u0001`，原样保留；
 * `<eq>…</eq>` 通过 mathToken 回调补成占位符。
 */
function htmlTableToTex(html, mathToken = (inner) => `$${inner}$`) {
    const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => (
        [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1].trim())
    )).filter((r) => r.length > 0);
    if (rows.length === 0) return null;
    const cols = Math.max(...rows.map((r) => r.length));
    const cellToTex = (cell) => {
        const s = cell
            .replace(/<eq>([\s\S]*?)<\/eq>/g, (_w, inner) => mathToken(inner.trim()))
            .replace(/<br\s*\/?>/gi, ' ');
        return inlineToTex(s);
    };
    const lines = rows.map((cells) => {
        const padded = [...cells, ...Array(Math.max(0, cols - cells.length)).fill('')];
        return `${padded.map(cellToTex).join(' & ')} \\\\`;
    });
    return [
        '\\begin{center}',
        `\\begin{tabular}{${'c'.repeat(cols)}}`,
        '\\hline',
        lines[0],
        '\\hline',
        ...lines.slice(1),
        '\\hline',
        '\\end{tabular}',
        '\\end{center}'
    ].join('\n');
}

/**
 * 通用：Markdown → LaTeX 片段（答案 / 解析共用）。
 * @param {string} md
 * @param {{images?: 'placeholder'|'keep'}} opts
 */
export function convertRichText(md, opts = {}) {
    const warnings = [];
    let text = stripBlockquote(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
    const images = [];
    const imageMode = opts.images ?? 'placeholder';

    // 行间公式
    const displayTokens = [];
    text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_w, inner) => {
        displayTokens.push(fixAlignedTag(fixTag(inner)));
        return `\n\n\u0001D${displayTokens.length - 1}\u0001\n\n`;
    });
    // 图片
    text = text.replace(/!\[[^\]]*\]\(([^)]+)\)/g, (_w, src) => {
        images.push(src.trim());
        return `\u0001I${images.length - 1}\u0001`;
    });
    // 图注行删掉
    const captions = [];
    text = text.split('\n').filter((line) => {
        const m = CAPTION_RE.exec(line.trim());
        if (m !== null) {
            captions.push(m[0].trim());
            return false;
        }
        return true;
    }).join('\n');
    // 行内公式
    const inlineTokens = [];
    const pushMath = (inner) => {
        inlineTokens.push(inner);
        return `\u0001M${inlineTokens.length - 1}\u0001`;
    };
    text = text.replace(/\$([^$\n]+?)\$/g, (_w, inner) => pushMath(inner));

    // 正文中的原书图号引用统一改写（图注行已在上面删除）
    text = rewriteFigureRefs(text);

    const displayStyle = opts.displayStyle ?? 'display';
    const restore = (s) => s
        .replace(/\u0001D(\d+)\u0001/g, (_w, i) => {
            const inner = displayTokens[Number(i)].trim();
            return displayStyle === 'inline'
                ? `$${inner.replace(/\s*\n\s*/g, ' ')}$`
                : `\n\n\\[ ${inner} \\]\n\n`;
        })
        .replace(/\u0001M(\d+)\u0001/g, (_w, i) => `$${inlineTokens[Number(i)].trim()}$`)
        .replace(/\u0001I(\d+)\u0001/g, (_w, i) => (
            typeof opts.imageLabel === 'function'
                ? opts.imageLabel(Number(i))
                : (imageMode === 'placeholder' ? `［解析图 ${Number(i) + 1}］` : '')
        ));
    const mathToken = (inner) => {
        inlineTokens.push(inner);
        return `\u0001M${inlineTokens.length - 1}\u0001`;
    };

    const blocks = text.split(/\n\s*\n/).map((b) => b.replace(/^[ \t]+|[ \t]+$/gm, '')).filter((b) => b.trim() !== '');
    const parts = [];
    const queue = [...blocks];
    let guard = 0;

    while (queue.length > 0) {
        guard += 1;
        if (guard > 5000) { warnings.push('BLOCK-LOOP'); break; }
        const block = queue.shift().trim();
        if (block === '') continue;

        if (/^\u0001D\d+\u0001$/.test(block)) {
            parts.push(restore(block).trim());
            continue;
        }
        if (/^<table[\s\S]*<\/table>$/i.test(block)) {
            const tex = htmlTableToTex(block, mathToken);
            if (tex !== null) { parts.push(restore(tex)); continue; }
        }
        // 含 HTML 标签（sub/sup/br 或表格夹在文字里）
        if (/<(?:table|sub|sup|br)\b/i.test(block)) {
            warnings.push('HTML-TAG');
            const converted = block
                .replace(/<sub>([\s\S]*?)<\/sub>/gi, (_w, inner) => mathToken(`_{${inner.trim()}}`))
                .replace(/<sup>([\s\S]*?)<\/sup>/gi, (_w, inner) => mathToken(`^{${inner.trim()}}`))
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<[^>]+>/g, ' ');
            queue.unshift(converted);
            continue;
        }

        const lines = block.split('\n').map((l) => l.replace(/[ \t]+$/, '')).filter((l) => l.trim() !== '');
        const isBullet = lines.length > 0 && lines.every((l) => /^\s*[-*]\s+/.test(l));
        if (isBullet) {
            const items = lines.map((l) => l.replace(/^\s*[-*]\s+/, ''));
            parts.push(`\\begin{itemize}\n${items.map((it) => `\t\\item ${restore(inlineToTex(it))}`).join('\n')}\n\\end{itemize}`);
            continue;
        }
        const isNumbered = lines.length > 0 && lines.every((l) => /^\d+[.)]\s+/.test(l));
        if (isNumbered && opts.numbered === 'paragraph') {
            for (const l of lines) {
                const m = /^(\d+)[.)]\s+(.*)$/.exec(l);
                parts.push(`（${m[1]}）${restore(inlineToTex(m[2]))}`);
            }
            continue;
        }
        parts.push(restore(inlineToTex(block)));
    }

    return { tex: parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(), images, captions, warnings: [...new Set(warnings)] };
}

/* ------------------------------------------------------------------ */
/* 知识点库                                                             */
/* ------------------------------------------------------------------ */

export function knowledgeIdOfPath(p) {
    return `W${crypto.createHash('md5').update(p).digest('hex').slice(0, 8)}`;
}

export function groupIdOfPath(p) {
    return `WG${crypto.createHash('md5').update(p).digest('hex').slice(0, 8)}`;
}

/** tags 数组（四级路径）→ meta.knowledge 条目。 */
export function knowledgeEntriesOfTags(tags) {
    const list = [];
    const seen = new Set();
    for (const raw of tags ?? []) {
        const p = String(raw ?? '').trim().replace(/^\[+/, '');
        if (p === '') continue;
        if (seen.has(p)) continue;
        seen.add(p);
        const segs = p.split('/').map((s) => s.trim()).filter((s) => s !== '');
        if (segs.length === 0) continue;
        list.push({
            library: 'wasio',
            id: knowledgeIdOfPath(segs.join('/')),
            name: segs[segs.length - 1],
            path: segs.slice(0, -1)
        });
    }
    return list;
}

/** 合并 points/groups 进 knowledge-wasio.json 的数据模型。 */
export function mergeKnowledgeLibrary(existing, paths) {
    const points = new Map();
    const groups = new Map();
    for (const item of existing?.points ?? []) points.set(item.id, item);
    for (const item of existing?.groups ?? []) groups.set(item.id, item);
    let seq = points.size;
    for (const rawPath of paths) {
        const segs = String(rawPath).split('/').map((s) => s.trim()).filter((s) => s !== '');
        if (segs.length === 0) continue;
        const full = segs.join('/');
        const id = knowledgeIdOfPath(full);
        if (!points.has(id)) {
            seq += 1;
            points.set(id, {
                id,
                seq,
                name: segs[segs.length - 1],
                path: segs.slice(0, -1),
                root: '竞赛',
                board: segs[0]
            });
        }
        for (let d = 1; d <= segs.length - 1; d += 1) {
            const prefix = segs.slice(0, d);
            const gid = groupIdOfPath(prefix.join('/'));
            if (!groups.has(gid)) {
                groups.set(gid, { id: gid, name: prefix[prefix.length - 1], level: d, path: prefix });
            }
        }
    }
    const sortedPoints = [...points.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const sortedGroups = [...groups.values()].sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, 'zh'));
    return {
        schema: 'gua-kp-wasio/1',
        library: 'wasio',
        name: existing?.name || 'Wasio 物理竞赛题库知识点',
        generatedAt: new Date().toISOString(),
        note: '由 scripts/import-wasio 从 wasio 题库四级考点路径生成（按导入进度增量增长）',
        stats: { points: sortedPoints.length, groups: sortedGroups.length },
        points: sortedPoints,
        groups: sortedGroups
    };
}

/**
 * 图片引用偏移校正。
 * 实测：难题集萃各卷的上游图片引用系统性前移（第一套 +4、第二套 +6），
 * 即 md 里引用的编号 r 实际指向的图片是 r − offset（对全卷图片总数取模）。
 * @param {string} src `data/images/<slug>/<name>-<n>.jpg`
 * @param {number} offset 向前偏移量（0 = 不校正）
 * @param {number|null} total 该卷图片总数（用于回绕）
 */
export function remapImageSrc(src, offset = 0, total = null) {
    if (!offset) return src;
    const m = /^(.*-)(\d+)(\.[A-Za-z0-9]+)$/.exec(String(src ?? ''));
    if (m === null) return src;
    const n = Number(m[2]);
    const N = total && total > 0 ? Number(total) : null;
    let idx = n - offset;
    if (N !== null) idx = ((idx - 1) % N + N) % N + 1;
    else if (idx < 1) idx = n;
    return `${m[1]}${idx}${m[3]}`;
}

/** 从 paper name 生成简洁来源名：书籍-难题集萃上册-力学-刚体动力学 → 难题集萃上册·力学·刚体动力学 */
export function prettyPaperName(name) {
    return String(name ?? '').replace(/^书籍-/, '').replace(/-/g, '·');
}

export { escChunk };
