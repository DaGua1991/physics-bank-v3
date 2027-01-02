'use strict';

/**
 * 确认入库：**三步固定顺序 + 幂等**（需求 §5.3）。
 *
 *   ① 分配 id 并写 `bank/<id>/{q.tex, meta.yml, fig/}`   （先写暂存目录，再整体 rename）
 *   ② 更新索引（扫 bank/ 重建，保证一致）
 *
 * 关键性质：
 *   - **失败不污染 bank/**：整题先写在 `bank/.tmp-*` 里，成功才 rename 成 `<id>`；
 *     中途抛错就把暂存目录删掉。所以 bank/ 里永远不会出现"写了一半的题"。
 *   - **幂等**：提交前先按内容指纹查题库，命中就返回已存在的 id，不产生第二条。
 *     指纹 = tex + 每张题图的**字节** + 关键元数据；**不含草稿 id**
 *     （否则换个草稿重提同一道题就认不出来了）。
 *   - **id 分配串行化**：进程内一条串行队列，两次提交不会拿到同一个号。
 *
 * 注意 id 分配同时要防"人工塞进 bank/ 的目录"：拿到的号如果已被占用就继续往后取。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const drafts = require('./drafts.cjs');
const texImport = require('./tex-import.cjs');
const { formatGuatex } = require('./tex-format.cjs');
const { checkFragment, describeViolation } = require('./fragment.cjs');
const { extractQtexAnswers } = require('./qtex-answers.cjs');
const { dumpMeta, parseMeta } = require('./yaml.cjs');
const { ensureIndex, rebuildIndex, applyIndexDelta } = require('./indexer.cjs');
const { repairQtexText } = require('./qtex-spec.cjs');

/** 入库错误。 */
class CommitError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'CommitError';
        this.code = code;
    }
}

/** 进程内串行队列：id 分配与索引更新都不能并发。 */
let chain = Promise.resolve();

/**
 * 排他执行。
 * @param task () => T
 * @returns {Promise<T>}
 */
function serialize(task) {
    const next = chain.then(task, task);
    chain = next.then(() => undefined, () => undefined);
    return next;
}

/** 保证文本以换行结尾（片段拼接时更整齐）。 */
function ensureNewline(text) {
    return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * 内容指纹。
 * @param dirs layout() 的结果。
 * @param draft 草稿。
 * @returns {string} 十六进制摘要。
 */
function contentFingerprint(dirs, draft) {
    const hash = crypto.createHash('sha256');
    hash.update(String(draft?.tex ?? ''));
    hash.update('\u0000');

    const meta = draft?.meta ?? {};
    for (const key of ['board', 'type', 'source']) {
        hash.update(`${key}:${meta[key] ?? ''}`);
        hash.update('\u0000');
    }
    hash.update(JSON.stringify(meta.tags ?? []));
    // 知识点也算进指纹：同一道题打了不同知识点，就该是不同条目（便于按知识点检索/对比）
    hash.update(JSON.stringify((meta.knowledge ?? []).map((item) => `${item?.library ?? ''}:${item?.id ?? item?.name ?? ''}`)));
    // 轨道/阶段/难度/种类也算进指纹：同一道题标成"高考"还是"竞赛"是两条不同的记录
    hash.update(JSON.stringify([
        meta.track ?? '', meta.stage ?? '', meta.difficulty ?? '', meta.kind ?? ''
    ]));
    hash.update('\u0000');

    /**
     * 题图目录：草稿默认按 `draft.id` 解析；存量题（题库目录，非草稿 id）可在 `draft.figDir`
     * 显式传入（格式整理后刷新 meta.fingerprint 用），其余调用方行为不变。
     */
    let figDir = typeof draft?.figDir === 'string' && draft.figDir !== '' ? draft.figDir : null;
    if (figDir === null) {
        try {
            figDir = drafts.draftDir(dirs, draft?.id);
        } catch {
            figDir = null;
        }
    }

    for (const fig of draft?.figs ?? []) {
        hash.update(String(fig?.file ?? ''));
        hash.update('\u0000');
        // 用**文件字节**而不是文件名：重切同一块之后内容变了，指纹必须跟着变
        try {
            hash.update(fs.readFileSync(path.join(figDir, fig.file)));
        } catch {
            hash.update('missing');
        }
        hash.update('\u0000');
    }

    return hash.digest('hex');
}

/**
 * 已入库题目的内容指纹（统一口径）。
 *
 * 与入库时的指纹完全一致：tex（不含尾部换行）+ meta 派生字段 + `meta.figs` 题图字节。
 * 之前 `updateItems` / `updateDerived` 自己调 `contentFingerprint` 时没传 figs 与目录，
 * 带图题保存一次元数据或源码后指纹就会漂移成「不含题图字节」的版本（幂等/查重失真）。
 * 这里统一从题库目录读取题图，供所有「已入库题目重算指纹」的入口复用。
 *
 * @param dirs layout() 的结果。
 * @param id 题目编号（题库目录名）。
 * @param tex q.tex 文本。
 * @param meta meta.yml 解析结果。
 * @param options.figDir 覆盖题图根目录（覆盖入库写盘前指向暂存目录 staging）。
 * @returns {string} 十六进制摘要。
 */
function itemContentFingerprint(dirs, id, tex, meta, options = {}) {
    const figs = (Array.isArray(meta?.figs) ? meta.figs : [])
        .filter((file) => typeof file === 'string' && file !== '')
        .map((file) => ({ file }));
    const figDir = typeof options.figDir === 'string' && options.figDir !== ''
        ? options.figDir
        : path.join(dirs.bank, String(id));
    return contentFingerprint(dirs, {
        id,
        tex: String(tex ?? '').replace(/\n$/, ''),
        meta,
        figs,
        figDir
    });
}

/**
 * 分配下一个 id（并防撞）。
 * @param dirs layout() 的结果。
 * @param year 年份。
 * @returns {{id: string, seq: number}}
 * @throws {CommitError} 连续号都被占用时。
 */
function allocateId(dirs, year) {
    let seq = Number(ensureIndex(dirs)?.seq) || 0;

    for (let attempt = 0; attempt < 1000; attempt += 1) {
        seq += 1;
        const id = `PHY-${year}-${String(seq).padStart(4, '0')}`;
        if (!fs.existsSync(path.join(dirs.bank, id))) return { id, seq };
    }
    throw new CommitError('id-exhausted', '连续 1000 个编号都被占用了，检查 bank/ 里是不是有异常目录');
}

/** 合并来源时使用的分隔符（与项目其它组合文本一致）。 */
const SOURCE_JOINER = ' / ';

/**
 * 在已有来源后追加当前导入的 tex 文件名。
 * - 已有来源为空：直接写入当前文件名；
 * - 当前文件名为空：保持原值；
 * - 已包含同名项（重复导入同一文件）：不重复追加。
 *
 * @param existing 旧 meta.source。
 * @param fileName 当前导入的 tex 文件名（不含扩展名，与新建题目的 source 口径一致）。
 * @returns {string}
 */
function appendSourceFileName(existing, fileName) {
    const old = String(existing ?? '').trim();
    const added = String(fileName ?? '').trim();
    if (added === '') return old;
    if (old === '') return added;
    const parts = old.split(SOURCE_JOINER).map((part) => part.trim());
    if (parts.includes(added)) return old;
    return `${old}${SOURCE_JOINER}${added}`;
}

/**
 * 把草稿提交入库。
 *
 * @param dirs layout() 的结果。
 * @param draft 草稿（来自 drafts.readDraft）。
 * @param options.overwriteTarget 要覆盖的已有题目 id（相似度判重命中且用户选择覆盖时传入）。
 *        复用该 id、覆盖其 q.tex / 题图 / 指纹，但**保留原 meta 的人工字段**
 *        （知识点、轨道、阶段、难度、标签、来源、答案、解析、复核等），避免抹掉老师批注。
 * @param options.appendSource 覆盖时是否把草稿来源（当前 tex 文件名）追加到旧 source 后；
 *        仅一键自动导入重复题时开启，其它覆盖入口保持原样。
 * @returns {Promise<object>} `{ id, duplicate, files, meta }`
 * @throws {CommitError} 草稿不存在、片段为空等。
 */
async function commitInner(dirs, draft, { skipIndex = false, overwriteTarget = null, appendSource = false } = {}) {
    if (draft === null || draft === undefined) {
        throw new CommitError('draft-not-found', '草稿不存在');
    }
    const tex = String(draft.tex ?? '').trim();
    if (tex === '') {
        throw new CommitError('empty-tex', '片段是空的，没什么可入库');
    }

    // 题库只存"题目本身"：djyproblem 环境之外不许有内容（板块标题归导出时按分组生成）
    const check = checkFragment(tex);
    if (!check.ok) {
        throw new CommitError(
            check.hasEnvironment ? 'fragment-has-outside-text' : 'fragment-missing-environment',
            describeViolation(check)
        );
    }

    /**
     * 入库前统一整理 q.tex 源码格式（行首缩进 + 连续空行压缩）。
     * 之后指纹、答案抽取、写盘都基于整理后的同一份文本，避免盘上内容与索引指纹不一致；
     * 整理失败（环境不配平）则保持原文，不阻断入库。
     */
    const formatted = formatGuatex(tex);
    let finalTex = formatted.ok ? formatted.tex.replace(/\n$/, '') : tex;
    // 入库前规范自检 + 无损自动修复（异常静默降级，不阻断入库；指纹/答案抽取/写盘均基于修复后的同一份文本）
    const spec = repairQtexText(`${finalTex}\n`);
    finalTex = spec.tex.replace(/\n$/, '');
    const specInfo = { specFixed: spec.specFixed, specWarnings: spec.specWarnings, specNotice: spec.specNotice };

    return serialize(() => {
        const fingerprint = contentFingerprint(dirs, { ...draft, tex: finalTex });
        const indexItems = ensureIndex(dirs).items;

        /**
         * 覆盖模式：用户已确认某道相似题，选择用新内容覆盖它。
         * - 只在目标 id 确实存在时生效；id 不存在就当普通入库（下面幂等/新建照常）。
         * - 复用原 id（不新建、不换号），保留旧 meta 的人工字段。
         */
        const overwrite = typeof overwriteTarget === 'string' && overwriteTarget !== ''
            ? indexItems.find((item) => item.id === overwriteTarget) ?? null
            : null;
        const id = overwrite !== null ? overwrite.id : allocateId(dirs, new Date().getFullYear()).id;
        const target = path.join(dirs.bank, id);
        const staging = path.join(dirs.bank, `.tmp-${id}-${crypto.randomBytes(3).toString('hex')}`);
        const now = new Date().toISOString();

        // 旧 meta 人工字段（覆盖时用）；新建时为空对象，不影响下面的组装。
        let preservedMeta = {};
        if (overwrite !== null) {
            try {
                const raw = fs.readFileSync(path.join(target, 'meta.yml'), 'utf8');
                const parsed = parseMeta(raw);
                if (parsed !== null && typeof parsed === 'object') preservedMeta = parsed;
            } catch {
                // 读不到旧 meta 就退化为内容字段齐全、人工字段为空——不阻断覆盖
            }
        }

        // —— 幂等：同一份内容已经入库过就直接返回（覆盖模式跳过，用户明确要覆盖）——
        if (overwrite === null) {
            const existing = indexItems.find((item) => item.fingerprint === fingerprint);
            if (existing !== undefined) {
                return { id: existing.id, duplicate: true, files: [], meta: null, ...specInfo };
            }
        }

        const files = [];
        /** 写入的 meta.yml 内容（要在 try 外面用，所以先声明）。 */
        let meta = null;
        try {
            fs.mkdirSync(path.join(staging, 'fig'), { recursive: true });
            fs.writeFileSync(path.join(staging, 'q.tex'), ensureNewline(finalTex), 'utf8');
            files.push('q.tex');

            // 题图：从草稿目录拷进题库（题库自此自包含，草稿删了也不影响）
            // ⚠️ 这是**草稿目录**（下面用到它的 `fig/` 子目录）——名字别叫混了：
            //    我一开始把变量名写成 draftFigDir 却取草稿目录本身，结果把 draft.json 拷进了题库、真图反而没拷。
            const draftDir = drafts.draftDir(dirs, draft.id);
            const draftFigDir = path.join(draftDir, 'fig');
            const figs = [];
            for (const fig of draft.figs ?? []) {
                // fig.file 形如 `fig/q1.png`（相对**草稿目录**）→ 必须用 draftDir 拼，
                // 别用 draftFigDir（那已经是 fig/ 了，会拼成 fig/fig/… 而找不到文件）
                const from = path.join(draftDir, fig.file);
                if (!fs.existsSync(from)) continue;
                const name = path.basename(fig.file);
                fs.copyFileSync(from, path.join(staging, 'fig', name));
                figs.push(path.posix.join('fig', name));
                files.push(path.posix.join('fig', name));
            }

            /**
             * ⚠️ 草稿 `fig/` 里的**其它图片也要搬走**。
             *
             * `figs` 只列"题图"（题图流水线管的那些）；可片段里还可能引用别的图——
             * 最典型的是 **`\djyxx` 选项里放的图**（选择题四个选项各是一张图）。
             * 那些图**不进 `figs`**（它们不该被题图流水线摆放），但必须跟着题目走，
             * 否则入库之后 `q.tex` 引用的是不存在的文件（用户实测：`PHY-2026-0017` 选项图全丢）。
             */
            let figEntries = [];
            try {
                figEntries = fs.readdirSync(draftFigDir).filter((name) => !name.startsWith('.')).sort();
            } catch {
                figEntries = [];
            }
            const listed = new Set(figs.map((entry) => path.basename(entry)));
            for (const name of figEntries) {
                if (listed.has(name)) continue;
                const from = path.join(draftFigDir, name);
                try {
                    if (!fs.statSync(from).isFile()) continue;
                } catch {
                    continue;
                }
                fs.copyFileSync(from, path.join(staging, 'fig', name));
                files.push(path.posix.join('fig', name));
            }

            /**
             * `assets`：片段里**所有**被引用的图，按**出现顺序**。
             *
             * 为什么要有它：`figs` 只表示"题图"（题图流水线要摆放的那些），而片段里还可能有
             * **选项里的图**（`\djyxx{…\includegraphics{…}}`）。题卡正文把每个 `\includegraphics`
             * 都编号成「［图 N］」，所以题卡要按**同一顺序**渲染这些图，编号才对得上。
             * 每条记 `file` 与 `widthCm`（没有 cm 宽度就为 null，题卡按自然尺寸兜底）。
             */
            const assets = [];
            {
                const re = /\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
                const metricsCache = new Map();
                let m;
                while ((m = re.exec(finalTex)) !== null) {
                    const file = String(m[2]).trim();
                    if (file === '') continue;
                    const stagedPath = path.join(staging, file);
                    if (!fs.existsSync(stagedPath)) continue;
                    const optionsText = m[1] ?? '';
                    const width = /(?:^|,)\s*width\s*=\s*([\d.]+)\s*cm/.exec(optionsText);
                    let widthCm = width === null ? null : Number(width[1]);
                    /**
                     * 兜底：片段里仍是 `[scale=…]`（源图尺寸读不出来时 buildFragment 会原样保留），
                     * 按图片像素/DPI 换算后同样写进 assets，题卡宽度信息才不会缺。
                     */
                    if (widthCm === null) {
                        const scale = /(?:^|,)\s*scale\s*=\s*([\d.]+)/.exec(optionsText);
                        if (scale !== null && typeof texImport.widthCmFromScale === 'function') {
                            widthCm = texImport.widthCmFromScale(Number(scale[1]), texImport.imageMetricsOfFile(stagedPath, metricsCache));
                        }
                    }
                    assets.push({ file, widthCm });
                }
            }

            // 答案/解析仍从整理前的正文抽取：整理只动行首缩进与空行，
            // 若从 finalTex 抽取，\djyjiexi 正文会带上缩进写进 meta.analysis（与既有元数据口径不一致）。
            const qtexAnswers = extractQtexAnswers(tex);
            meta = {
                id,
                board: draft.meta?.board ?? '',
                type: draft.meta?.type ?? '',
                tags: Array.isArray(draft.meta?.tags) ? draft.meta.tags : [],
                /**
                 * 知识点（题库里的固定条目）：`[{ id, name, path }]`。
                 * 单独一个字段，不混进 tags——这样能按 id 精确检索、按层级统计。
                 */
                knowledge: Array.isArray(draft.meta?.knowledge) ? draft.meta.knowledge : [],
                /**
                 * 轨道 / 阶段 / 难度 / 种类：人工标（难度不自动判，需求 §8）。
                 * 轨道与知识点**正交**——同一道题可以标竞赛，同时挂高考知识点。
                 */
                track: draft.meta?.track ?? '',
                stage: draft.meta?.stage ?? '',
                difficulty: drafts.difficultyOf(draft.meta?.difficulty),
                kind: draft.meta?.kind ?? '',
                source: draft.meta?.source ?? '',
                /** 结构化的出处（年份/地区/卷名/题号，或竞赛的赛事/轮次/题号）。 */
                origin: draft.meta?.origin !== null && typeof draft.meta?.origin === 'object' && !Array.isArray(draft.meta?.origin)
                    ? draft.meta.origin
                    : {},
                /** 答案与解析：手工填了优先；否则从 q.tex 的 \djykh / \djyda / djyjiexi 回填。 */
                answer: String(draft.meta?.answer ?? '').trim() || qtexAnswers.answer,
                analysis: String(draft.meta?.analysis ?? '').trim() || qtexAnswers.analysis,
                answerSource: (() => {
                    const source = typeof draft.meta?.answerSource === 'string' ? draft.meta.answerSource.trim() : '';
                    if (['human', 'ai', 'mixed'].includes(source)) return source;
                    const hasAnswer = String(qtexAnswers.answer ?? '').trim() !== '' || String(qtexAnswers.analysis ?? '').trim() !== '';
                    return hasAnswer ? 'human' : '';
                })(),
                figs,
                assets,
                /** 复核状态（枚举）+ 备注。 */
                review: draft.meta?.review ?? '',
                reviewNote: draft.meta?.reviewNote ?? '',
                created: draft.createdAt ?? now,
                updated: now,
                fingerprint
            };

            /**
             * 覆盖模式：以旧 meta 为底，只覆盖"内容派生"字段，保留人工维护字段。
             * 保留：knowledge / track / stage / difficulty / tags / board / kind /
             *       source / origin / answer / analysis / answerSource / review / reviewNote / created / id
             * 覆盖：figs / assets / updated / fingerprint（随新题内容与新题图变化）
             * 仅一键自动导入（appendSource=true）时：source 在旧值后追加当前 tex 文件名；
             * 旧值为空则直接写入当前文件名。
             */
            if (overwrite !== null) {
                meta = {
                    ...preservedMeta,
                    id,
                    figs,
                    assets,
                    updated: now,
                    created: preservedMeta.created ?? meta.created,
                    fingerprint
                };
                if (appendSource === true) {
                    meta.source = appendSourceFileName(preservedMeta.source, draft.meta?.source);
                }
                /**
                 * 指纹必须基于**最终落盘**的 meta 计算。
                 *
                 * 覆盖保留旧 meta 的人工字段、且可能追加 source，与草稿 meta 并不相同；
                 * 若沿用覆盖前按草稿算出的 fingerprint，写盘后的 meta.fingerprint 无法由
                 * meta.yml + q.tex + 题图复现（实测 73 题不一致），后续重导/改元数据即失真。
                 */
                meta.fingerprint = itemContentFingerprint(dirs, id, finalTex, meta, { figDir: staging });
            }
            fs.writeFileSync(path.join(staging, 'meta.yml'), dumpMeta(meta), 'utf8');
            files.push('meta.yml');

            // 整题原子落位：覆盖模式下先把旧目录挪走做备份，成功后再删备份（失败可回滚）
            if (overwrite !== null && fs.existsSync(target)) {
                const backup = path.join(dirs.bank, `.bak-${id}-${crypto.randomBytes(3).toString('hex')}`);
                fs.renameSync(target, backup);
                try {
                    fs.renameSync(staging, target);
                    fs.rmSync(backup, { recursive: true, force: true });
                } catch (error) {
                    // 回滚：新目录挪到 staging，旧目录复位
                    try { if (fs.existsSync(target)) fs.renameSync(target, staging); } catch { /* ignore */ }
                    try { fs.renameSync(backup, target); } catch { /* ignore */ }
                    throw error;
                }
            } else {
                fs.renameSync(staging, target);
            }
        } catch (error) {
            // 失败就把暂存目录清掉：bank/ 里不留半成品
            try {
                fs.rmSync(staging, { recursive: true, force: true });
            } catch {
                /* 清不掉也只能算了，但绝不把它当成品 */
            }
            throw error;
        }

        // ② 索引：扫描重建（索引不是真源，重建永远是对的）
        /**
         * 索引重建失败**不能**让入库失败：题已经 rename 进 bank/ 了，报 500 会让人以为
         * 没入库而重试 → 同一题反复分配编号（这条和 S1 是同一个现场）。
         */
        try {
            // 批量导入可跳过：成百上千条时，每条都重建索引是 O(n²)；工具在末尾统一重建一次
            if (skipIndex !== true) applyIndexDelta(dirs, { upsert: [id] });
        } catch {
            /* 索引是缓存，下次读的时候会重建 */
        }

        return { id, duplicate: false, overwritten: overwrite !== null, files, meta: JSON.parse(JSON.stringify(meta)), ...specInfo };
    });
}


/**
 * **进程内串行队列**：同一时刻只让一个 commit 走"分配 id → 写目录"这段临界区。
 *
 * 为什么需要：`allocateId()` 是"seq+1 → 检查目录存在 → 返回"，
 * 两个并发 commit 可能拿到**同一个 seq**（检查与 rename 之间有窗口）。
 * 界面是单线程基本碰不到，但"批量工具 + 界面同时跑"就会。
 * 队列只保证**进程内**串行；跨进程要锁文件（暂不需要）。
 * 失败不会阻塞后续（链上 catch 掉）。
 */
let commitChain = Promise.resolve();
function commit(dirs, draft, options = {}) {
    const run = commitChain.then(() => commitInner(dirs, draft, options));
    commitChain = run.then(() => undefined, () => undefined);
    return run;
}

module.exports = { CommitError, contentFingerprint, itemContentFingerprint, allocateId, appendSourceFileName, commit, serialize };
