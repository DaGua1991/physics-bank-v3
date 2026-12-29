'use strict';

/**
 * 编辑态草稿仓库（`<题库根>/_drafts/<draftId>/`）。
 *
 * 需求文档里编辑态是内存态；落盘之后有三件好处：
 *   1. 刷新页面 / 崩了不丢工作现场（M2 的验收标准之一）；
 *   2. 预览要用的原图有地方放，切图可以反复重裁而不动 `bank/`；
 *   3. 「失败的识别/编译不得污染 bank/」从"小心操作"变成结构上做不到。
 *
 * 一个草稿目录：
 *   _drafts/<draftId>/draft.json   — 全部状态（tex / 标题 / 元数据 / 来源）
 *   _drafts/<draftId>/source.png   — 原图（可选）
 *   _drafts/<draftId>/fig/         — 切好的题图（M3 起用）
 *
 * 所有写入都是「写临时文件 → rename」，避免半截 JSON 被读到。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** 草稿 id 的形状：`d-` + 8 位十六进制。既是身份，也是防目录穿越的白名单。 */
const DRAFT_ID_PATTERN = /^d-[0-9a-f]{8}$/;

/** 原图上限（base64 解码后）。 */
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;

/** 单张题图上限。 */
const MAX_FIGURE_BYTES = 16 * 1024 * 1024;

/** PNG 签名：用来确认前端传上来的确实是图，而不是别的东西。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 元数据默认值。难度不自动判（需求 §8），所以留空。 */
/**
 * 轨道：这道题**给谁用**。与"知识点"正交——同一个「质点」既服务高考也服务竞赛。
 * 单选做主分类（组卷时"只出竞赛题"语义才干净），交叉情况用 tags 自由标。
 */
const TRACKS = ['高考', '竞赛', '强基', '自编'];

/** 阶段：**按轨道给候选**。高考看轮次，竞赛看轮次（竞赛的难度基本由它表达）。 */
const STAGES = {
    高考: ['一轮', '二轮', '三轮/套卷', '专题'],
    竞赛: ['预赛', '复赛-理论', '复赛-实验', '决赛-理论', '决赛-实验', '集训队', '模拟'],
    强基: ['笔试', '面试', '专题'],
    自编: ['专题', '套卷']
};

/** 题目种类：竞赛题分理论/实验（这是竞赛特有的一刀）。 */
const KINDS = ['理论', '实验'];

/** 复核状态。 */
const REVIEW_STATES = ['未复核', '已复核', '待订正'];

/** origin 允许的键（结构化的出处；空值一律丢掉）。 */
const ORIGIN_KEYS = ['contest', 'year', 'round', 'section', 'region', 'paper', 'no'];

const DEFAULT_META = {
    board: '高中物理',
    type: '选择题',
    tags: [],
    source: '',
    /**
     * 知识点（来自知识点库的**固定**条目）：`[{ library, id, name, path }]`。
     *
     * 与自由填写的 `tags` 分开：知识点有 id、有层级路径，能按它做统计/检索；
     * tags 是人随手写的标签。`library` 标出这一条来自哪份库（高考 / 竞赛 / …），
     * 于是同一个题库可以同时挂多份知识点库。
     */
    knowledge: [],
    /** 高考章节目录：`[{ id, name, path }]`（多选，可挂多节）。 */
    catalog: [],
    /** 轨道（见 TRACKS）；空串 = 未标。 */
    track: '',
    /** 阶段（见 STAGES，按轨道给候选）；也允许自己写。 */
    stage: '',
    /** 难度 1–5；**语义随轨道解释**（高考：易→难；竞赛一般留空，用 stage 表达）。 */
    difficulty: null,
    /** 理论 / 实验（竞赛）。 */
    kind: '',
    /** 复核状态（旧数据里的 `review: []` 读进来会归一成空串）。 */
    review: '',
    /** 复核备注。 */
    reviewNote: '',
    /** 答案（选择题字母或文本）——导出"答案版"时人工核对用。 */
    answer: '',
    /** 解析 / 思路。 */
    analysis: '',
    /** 答案解析来源：''=未知，human=人工，ai=模型求解，mixed=人工+模型。 */
    answerSource: '',
    /** 结构化的出处：`{ contest, year, round, section, region, paper, no }`（只留填了的）。 */
    origin: {}
};

/** 单个条目的上限（防止畸形数据把 meta.yml 撑爆）。 */
const MAX_KNOWLEDGE = 40;
const MAX_CATALOG = 20;

/** 题型白名单（图摆放规则按它分派，见 PLAN §3.1）。 */
const TYPES = ['选择题', '实验题', '计算题', '填空题'];

/** 草稿文件的读写错误。 */
class DraftError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'DraftError';
        this.code = code;
    }
}

/**
 * 判断一个 id 是不是合法草稿 id。
 * @param id 待检查的 id。
 * @returns {boolean}
 */
function isDraftId(id) {
    return typeof id === 'string' && DRAFT_ID_PATTERN.test(id);
}

/**
 * 生成一个新的草稿 id。
 * @returns {string}
 */
function newDraftId() {
    return `d-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 草稿目录。
 * @param dirs layout() 的结果。
 * @param id 草稿 id。
 * @returns {string} 绝对路径。
 * @throws {DraftError} id 形状不对时。
 */
function draftDir(dirs, id) {
    if (!isDraftId(id)) throw new DraftError('bad-draft-id', `非法草稿 id：${id}`);
    return path.join(dirs.drafts, id);
}

/** 原子写一个文本文件。 */
function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
}

/** 原子写一个二进制文件。 */
function writeAtomicBuffer(file, buffer) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, file);
}

/**
 * 归一元数据：只保留已知字段，tags 去空去重。
 * @param patch 用户给的元数据片段。
 * @param base 现有元数据。
 * @returns {object} 归一后的元数据。
 */
function normalizeMeta(patch, base = DEFAULT_META) {
    const merged = { ...DEFAULT_META, ...base };
    if (patch === undefined || patch === null || typeof patch !== 'object') return merged;

    for (const key of ['board', 'type', 'source']) {
        if (typeof patch[key] === 'string') merged[key] = patch[key];
    }
    if (patch.type !== undefined && !TYPES.includes(merged.type)) merged.type = DEFAULT_META.type;

    if (Array.isArray(patch.tags)) {
        merged.tags = [...new Set(patch.tags.map((tag) => String(tag).trim()).filter((tag) => tag !== ''))];
    } else if (typeof patch.tags === 'string') {
        merged.tags = [...new Set(patch.tags.split(/[,，]/).map((tag) => tag.trim()).filter((tag) => tag !== ''))];
    }
    // —— 轨道 / 阶段 / 种类 / 复核：枚举校验，不认识的就置空（不塞脏值）——
    if (typeof patch.track === 'string') {
        const value = patch.track.trim();
        merged.track = TRACKS.includes(value) ? value : '';
    }
    if (typeof patch.stage === 'string') merged.stage = patch.stage.trim().slice(0, 40);
    if (patch.difficulty !== undefined) merged.difficulty = difficultyOf(patch.difficulty);
    if (typeof patch.kind === 'string') {
        const value = patch.kind.trim();
        merged.kind = KINDS.includes(value) ? value : '';
    }
    if (patch.review !== undefined) {
        // 兼容旧数据：`review: []`（字符串数组）读进来归一成空串
        const raw = Array.isArray(patch.review) ? (patch.review[0] ?? '') : patch.review;
        const value = String(raw ?? '').trim();
        if (REVIEW_STATES.includes(value)) {
            merged.review = value;
        } else if (value !== '') {
            // 旧数据里可能是「考点待复核」这类自由文本：**别丢**，挪进备注
            merged.review = '';
            merged.reviewNote = merged.reviewNote === '' ? value : `${value}；${merged.reviewNote}`;
        } else {
            merged.review = '';
        }
    }
    for (const key of ['reviewNote', 'answer', 'analysis']) {
        if (typeof patch[key] === 'string') merged[key] = patch[key].trim().slice(0, key === 'answer' ? 400 : 4000);
    }
    if (typeof patch.answerSource === 'string') {
        const value = patch.answerSource.trim();
        merged.answerSource = ['human', 'ai', 'mixed', ''].includes(value) ? value : '';
    } else if (typeof patch.answer === 'string' || typeof patch.analysis === 'string') {
        // 手工改答案/解析但没有显式来源：有内容即为人工。
        merged.answerSource = (String(merged.answer ?? '').trim() !== '' || String(merged.analysis ?? '').trim() !== '') ? 'human' : '';
    } else if (!merged.answerSource) {
        // 旧 meta.yml 没有该字段时，入库/编辑后的默认来源由现有内容推断。
        merged.answerSource = (String(merged.answer ?? '').trim() !== '' || String(merged.analysis ?? '').trim() !== '') ? 'human' : '';
    }
    if (patch.origin !== undefined && patch.origin !== null && typeof patch.origin === 'object' && !Array.isArray(patch.origin)) {
        const origin = {};
        for (const key of ORIGIN_KEYS) {
            const value = patch.origin[key];
            if (value === undefined || value === null) continue;
            const text = String(value).trim();
            if (text !== '') origin[key] = /^\d+$/.test(text) ? Number(text) : text;
        }
        merged.origin = origin;
    }

    if (Array.isArray(patch.knowledge)) {
        /** 归一知识点：只要有名字的条目，按 id（没有就按名字）去重。 */
        const seen = new Set();
        const list = [];
        for (const item of patch.knowledge) {
            const name = String(item?.name ?? '').trim();
            if (name === '') continue;
            const id = String(item?.id ?? '').trim();
            const library = String(item?.library ?? '').trim();
            const key = id !== '' ? `${library}:${id}` : `${library}:name:${name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            list.push({
                // 来自哪份知识点库（多库并存的标识；老数据没有这个键 → 空串）
                library,
                id,
                name,
                path: Array.isArray(item?.path)
                    ? item.path.map((part) => String(part).trim()).filter((part) => part !== '')
                    : []
            });
            if (list.length >= MAX_KNOWLEDGE) break;
        }
        merged.knowledge = list;
    }

    if (Array.isArray(patch.catalog)) {
        const seen = new Set();
        const list = [];
        for (const item of patch.catalog) {
            const id = String(item?.id ?? '').trim();
            const name = String(item?.name ?? '').trim();
            if (id === '' && name === '') continue;
            const key = id || `name:${name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            list.push({
                id,
                name,
                path: Array.isArray(item?.path)
                    ? item.path.map((part) => String(part).trim()).filter((part) => part !== '')
                    : []
            });
            if (list.length >= MAX_CATALOG) break;
        }
        merged.catalog = list;
    }

    return merged;
}

/**
 * 建一个草稿。
 * @param dirs layout() 的结果。
 * @param options.source 来源描述 `{ kind, name? }`。
 * @param options.tex 初始片段。
 * @returns {object} 草稿对象。
 */
function createDraft(dirs, { source = { kind: 'blank' }, tex = '' } = {}) {
    const id = newDraftId();
    const now = new Date().toISOString();
    const draft = {
        id,
        createdAt: now,
        updatedAt: now,
        title: '',
        tex: typeof tex === 'string' ? tex : '',
        meta: normalizeMeta({}, DEFAULT_META),
        /** 切好的题图（顺序即编号）。 */
        figs: [],
        /** 正文宽度标定：`{ textWidthPx }`。没有就按"整页截图"估。 */
        calibration: null,
        /** 入库标记 `{ id, at }`：入库成功后才写，界面据此显示"已入库"。 */
        committed: null,
        source: {
            kind: typeof source?.kind === 'string' ? source.kind : 'blank',
            name: typeof source?.name === 'string' ? source.name : null,
            hasImage: false
        }
    };

    fs.mkdirSync(path.join(dirs.drafts, id, 'fig'), { recursive: true });
    writeAtomic(path.join(dirs.drafts, id, 'draft.json'), `${JSON.stringify(draft, null, 2)}\n`);
    return draft;
}

/**
 * 读一个草稿。
 * @param dirs layout() 的结果。
 * @param id 草稿 id。
 * @returns {object|null} 不存在返回 null。
 */
/**
 * 图片文件的版本号（毫秒 mtime）；文件不在就返回 null。
 * @param file 图片绝对路径。
 * @returns {number|null} 版本号。
 */
function imageVersionOf(file) {
    try {
        return Math.round(fs.statSync(file).mtimeMs);
    } catch {
        return null;
    }
}

function readDraft(dirs, id) {
    const dir = draftDir(dirs, id);
    let raw;
    try {
        raw = fs.readFileSync(path.join(dir, 'draft.json'), 'utf8');
    } catch {
        return null;
    }

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new DraftError('draft-corrupt', `草稿 ${id} 的 draft.json 解析失败`);
    }

    // hasImage 以磁盘为准，不信 JSON 里的字段（文件可能被手工删掉）。
    return {
        ...parsed,
        meta: normalizeMeta(parsed.meta, DEFAULT_META),
        // 题图同样以磁盘为准：文件没了就从列表里剔掉，别留一条指向空文件的记录。
        figs: (Array.isArray(parsed.figs) ? parsed.figs : [])
            .filter((fig) => typeof fig?.file === 'string' && fs.existsSync(path.join(dir, fig.file)))
            .map((fig, index) => ({ ...fig, slot: index + 1 })),
        calibration: parsed.calibration ?? null,
        source: {
            kind: parsed.source?.kind ?? 'blank',
            name: parsed.source?.name ?? null,
            hasImage: fs.existsSync(path.join(dir, 'source.png')),
            /**
             * **图片自己的版本号**（源图文件的 mtime）。
             *
             * 界面上拿它当 `?v=` 用。为什么不用草稿的 `updatedAt`：草稿每保存一次
             * （自动保存、切图上传）就会变，于是图片 URL 跟着变 → 浏览器重新拉图 →
             * 原图"一闪一闪"（还白闪一下，因为取景器换 src 会清掉已量到的尺寸）。
             * 用文件 mtime 就只在**图片真的被重写**时才换 URL。
             */
            imageVersion: imageVersionOf(path.join(dir, 'source.png'))
        }
    };
}

/**
 * 保存草稿（局部更新）。
 * @param dirs layout() 的结果。
 * @param id 草稿 id。
 * @param patch `{ tex?, title?, meta?, source? }`
 * @returns {object} 更新后的草稿。
 * @throws {DraftError} 草稿不存在时。
 */
function saveDraft(dirs, id, patch = {}) {
    const current = readDraft(dirs, id);
    if (current === null) throw new DraftError('draft-not-found', `草稿不存在：${id}`);

    const next = {
        ...current,
        title: typeof patch.title === 'string' ? patch.title : current.title,
        tex: typeof patch.tex === 'string' ? patch.tex : current.tex,
        meta: patch.meta === undefined ? current.meta : normalizeMeta(patch.meta, current.meta),
        calibration: patch.calibration === undefined ? current.calibration : normalizeCalibration(patch.calibration),
        committed: patch.committed === undefined ? current.committed : normalizeCommitted(patch.committed),
        updatedAt: new Date().toISOString()
    };
    if (patch.source !== undefined) {
        next.source = {
            kind: typeof patch.source?.kind === 'string' ? patch.source.kind : current.source.kind,
            name: typeof patch.source?.name === 'string' ? patch.source.name : current.source.name,
            hasImage: current.source.hasImage
        };
    }

    writeAtomic(path.join(draftDir(dirs, id), 'draft.json'), `${JSON.stringify(next, null, 2)}\n`);
    return next;
}

/**
 * 存原图（base64，不带 data: 前缀）。
 * @param dirs layout() 的结果。
 * @param id 草稿 id。
 * @param options.data base64 字符串。
 * @param options.name 原始文件名（可选）。
 * @param options.kind 来源类型（paste / file / inbox）。
 * @returns {object} 更新后的草稿。
 * @throws {DraftError} base64 无法解码或超限时。
 */
function saveSource(dirs, id, { data, name = null, kind = 'paste' } = {}) {
    const dir = draftDir(dirs, id);
    if (readDraft(dirs, id) === null) throw new DraftError('draft-not-found', `草稿不存在：${id}`);
    if (typeof data !== 'string' || data === '') throw new DraftError('bad-source', '缺少图片数据');

    const base64 = data.replace(/^data:[^,]+,/, '');
    // Node 的 base64 解码器会静默忽略非法字符——不校验的话，一段垃圾会被写成
    // 一个坏掉的 source.png，等到预览/切图时才炸。所以这里先从严格校验。
    if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) {
        throw new DraftError('bad-source', '图片数据不是合法的 base64');
    }
    let buffer;
    try {
        buffer = Buffer.from(base64, 'base64');
    } catch {
        throw new DraftError('bad-source', '图片数据不是合法的 base64');
    }
    if (buffer.length === 0) throw new DraftError('bad-source', '图片数据为空');
    if (buffer.length > MAX_SOURCE_BYTES) {
        throw new DraftError('source-too-large', `原图超过 ${Math.round(MAX_SOURCE_BYTES / 1024 / 1024)} MB`);
    }

    writeAtomicBuffer(path.join(dir, 'source.png'), buffer);
    return saveDraft(dirs, id, { source: { kind, name } });
}

/**
 * 归一标定值：只留一个正数像素宽，其余当没标定。
 * @param patch `{ textWidthPx }`
 * @returns {{textWidthPx: number}|null}
 */
function normalizeCalibration(patch) {
    if (patch === null || patch === undefined) return null;
    const width = Number(patch.textWidthPx);
    if (!Number.isFinite(width) || width <= 20) return null;

    // 顺手把标定时画的框也留着：界面上可以把这条参考线画回图中，便于核对
    const box = patch.box;
    const hasBox = box !== null && box !== undefined
        && Number.isFinite(Number(box.x)) && Number.isFinite(Number(box.y))
        && Number(box.width) > 0 && Number(box.height) > 0;
    /**
     * 除了标定宽度本身，还留几样**自动分析**带来的东西：
     *   - `source`：这次标定是自动分析还是手拖的（界面要如实说明）
     *   - `textLeft` / `textRight` / `textH`：版心左右缘与正文行高（可画参考线核对）
     *   - `deskewUrl` / `deskewDeg`：倾斜摆正后的整图地址与角度。
     *     **坐标全都是相对这张摆正图的**，所以刷新之后必须继续用它，
     *     否则标定框与题图会整体错位。
     */
    const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
    // ⚠️ 别只写 Number.isFinite(Number(value))：`Number(null) === 0`，会把"没量到"存成 0
    const number = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
        ? null
        : Math.round(Number(value)));
    const source = patch.source === 'auto' ? 'auto' : 'manual';
    return {
        textWidthPx: Math.round(width),
        box: hasBox
            ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
            : null,
        source,
        textLeft: number(patch.textLeft),
        textRight: number(patch.textRight),
        textH: number(patch.textH),
        deskewUrl: text(patch.deskewUrl),
        deskewDeg: patch.deskewDeg === null || patch.deskewDeg === undefined || patch.deskewDeg === ''
            || !Number.isFinite(Number(patch.deskewDeg))
            ? null
            : Math.round(Number(patch.deskewDeg) * 100) / 100
    };
}

/**
 * 取难度值：1–5 的整数，其余（null / 空串 / 越界 / 乱写）一律 null。
 *
 * ⚠️ 别写成 `Number.isFinite(Number(value))`：`Number(null) === 0`，于是"没标难度"
 * 会变成 0 写进 meta.yml 与索引（踩过）。
 *
 * @param value 原始值。
 * @returns {number|null} 1–5 或 null。
 */
function difficultyOf(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 1 || number > 5) return null;
    return Math.round(number);
}

/** 把难度归一接进 meta：所有入口都走同一个判断。 */
function normalizeDifficultyField(meta) {
    return meta === null || typeof meta !== 'object' ? meta : { ...meta, difficulty: difficultyOf(meta.difficulty) };
}

/**
 * 归一"已入库"标记。
 * @param patch `{ id, at }` 或 null（清掉标记）。
 * @returns {{id: string, at: string}|null}
 */
function normalizeCommitted(patch) {
    if (patch === null || patch === undefined) return null;
    const id = typeof patch.id === 'string' ? patch.id.trim() : '';
    if (id === '') return null;
    return { id, at: typeof patch.at === 'string' && patch.at !== '' ? patch.at : new Date().toISOString() };
}

/**
 * 从 PNG 头里读真实像素尺寸。
 *
 * 为什么不信任前端报的尺寸：前端算错一次，题图宽度就跟着错，而且在页面上看不出异常
 * （图还是那张图，只是宽了 10%）。PNG 的 IHDR 就在文件头上，读 8 个字节的事。
 *
 * @param buffer 文件内容。
 * @returns {{width: number, height: number}|null} 不是 PNG 或尺寸离谱时返回 null。
 */
function readPngSize(buffer) {
    if (buffer.length < 24) return null;
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (!(width > 0 && height > 0) || width > 100000 || height > 100000) return null;
    return { width, height };
}

/** 解一段 base64 图片数据（严格校验，理由同 saveSource）。 */
function decodeImage(data, limit, label) {
    if (typeof data !== 'string' || data === '') throw new DraftError('bad-figure', `${label}：缺少图片数据`);
    const base64 = data.replace(/^data:[^,]+,/, '');
    if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) throw new DraftError('bad-figure', `${label}：不是合法的 base64`);
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) throw new DraftError('bad-figure', `${label}：图片数据为空`);
    if (buffer.length > limit) {
        throw new DraftError('figure-too-large', `${label}：超过 ${Math.round(limit / 1024 / 1024)} MB`);
    }
    return buffer;
}

/**
 * 存题图（整批替换）。
 *
 * 顺序就是编号：数组第 i 个写成 `fig/q{i+1}.png`，所以"重排"在宿主侧只是重写文件，
 * 不需要额外的重命名逻辑；数量变少时多出来的旧文件会被删掉。
 *
 * @param dirs layout() 的结果。
 * @param id 草稿 id。
 * @param figures `[{ data(base64), box, placement, widthCm }]`（顺序即编号）。
 * @returns {object} 更新后的草稿。
 */
function saveFigures(dirs, id, figures = []) {
    const dir = draftDir(dirs, id);
    const current = readDraft(dirs, id);
    if (current === null) throw new DraftError('draft-not-found', `草稿不存在：${id}`);
    if (!Array.isArray(figures)) throw new DraftError('bad-figure', 'figures 必须是数组');

    const figDir = path.join(dir, 'fig');
    fs.mkdirSync(figDir, { recursive: true });

    const saved = [];
    const optionSaved = [];
    figures.forEach((figure, index) => {
        const slot = index + 1;
        const buffer = decodeImage(figure?.data, MAX_FIGURE_BYTES, `第 ${slot} 张题图`);
        const size = readPngSize(buffer);
        if (size === null) throw new DraftError('bad-figure', `第 ${slot} 张题图不是合法的 PNG`);

        writeAtomicBuffer(path.join(figDir, `q${slot}.png`), buffer);
        const entry = {
            slot,
            file: path.join('fig', `q${slot}.png`),
            width: size.width,
            height: size.height,
            box: figure?.box ?? null,
            placement: typeof figure?.placement === 'string' ? figure.placement : 'stemCenter',
            widthCm: Number(figure?.widthCm) || null,
            role: figure?.role === 'option' ? 'option' : (figure?.role === 'answer' ? 'answer' : figure?.role === 'analysis' ? 'analysis' : 'stem'),
            option: typeof figure?.slot === 'string' ? figure.slot : undefined
        };
        if (entry.role === 'option') optionSaved.push(entry);
        else saved.push(entry);
    });

    // 数量变少 → 删掉多余的旧文件，别让 fig/ 里留着已经不在列表里的图。
    for (const name of fs.readdirSync(figDir)) {
        const match = /^q(\d+)\.png$/.exec(name);
        if (match === null) continue;
        if (Number(match[1]) > figures.length) fs.rmSync(path.join(figDir, name), { force: true });
    }

    const next = { ...current, figs: saved, optionFigs: optionSaved, updatedAt: new Date().toISOString() };
    writeAtomic(path.join(dir, 'draft.json'), `${JSON.stringify(next, null, 2)}\n`);
    return next;
}

/** 删一个草稿目录。 */
function deleteDraft(dirs, id) {
    const dir = draftDir(dirs, id);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
}

/**
 * 列出全部草稿（按更新时间倒序）。
 * @param dirs layout() 的结果。
 * @returns {object[]} 摘要数组。
 */
function listDrafts(dirs) {
    let entries;
    try {
        entries = fs.readdirSync(dirs.drafts, { withFileTypes: true });
    } catch {
        return [];
    }

    const summaries = [];
    for (const entry of entries) {
        if (!entry.isDirectory() || !isDraftId(entry.name)) continue;
        try {
            const draft = readDraft(dirs, entry.name);
            if (draft === null) continue;
            summaries.push({
                id: draft.id,
                updatedAt: draft.updatedAt,
                title: draft.title,
                type: draft.meta.type,
                tags: draft.meta.tags,
                source: draft.source,
                committed: draft.committed,
                hasTex: draft.tex.trim() !== ''
            });
        } catch {
            // 坏掉的草稿不该让整个列表挂掉
        }
    }
    // 主序看更新时间；同一毫秒内改过的两份草稿时间戳会完全相同，再用 id 定序，
    // 免得"最近更新在前"变成一个随机的说法。
    return summaries.sort((a, b) => {
        const byTime = String(b.updatedAt).localeCompare(String(a.updatedAt));
        return byTime !== 0 ? byTime : String(b.id).localeCompare(String(a.id));
    });
}

/**
 * 草稿指纹：入库幂等（M4）用它判断"同一份内容重复提交"。
 * @param draft 草稿对象。
 * @returns {string} 十六进制摘要。
 */
function draftFingerprint(draft) {
    const hash = crypto.createHash('sha256');
    hash.update(String(draft.tex ?? ''));
    hash.update('\u0000');
    hash.update(JSON.stringify(draft.meta ?? {}));
    hash.update('\u0000');
    hash.update(JSON.stringify(draft.calibration ?? null));
    hash.update('\u0000');
    const figs = draft.figs ?? [];
    for (const fig of figs) {
        hash.update(String(fig.file ?? fig));
        hash.update(String(fig.widthCm ?? ''));
        hash.update('\u0000');
    }
    return hash.digest('hex');
}

module.exports = {
    difficultyOf,
    TRACKS,
    STAGES,
    KINDS,
    REVIEW_STATES,
    ORIGIN_KEYS,
    DRAFT_ID_PATTERN,
    MAX_SOURCE_BYTES,
    MAX_FIGURE_BYTES,
    DEFAULT_META,
    TYPES,
    DraftError,
    isDraftId,
    newDraftId,
    draftDir,
    normalizeMeta,
    normalizeCalibration,
    normalizeCommitted,
    readPngSize,
    saveFigures,
    createDraft,
    readDraft,
    saveDraft,
    saveSource,
    deleteDraft,
    listDrafts,
    draftFingerprint
};
