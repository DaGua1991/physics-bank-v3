'use strict';

/**
 * gua 模板资产的定位与同步。
 *
 * 预览要能编译，`<题库根>/templates/` 下必须有三件东西：
 *   guaLearningPlan.cls、guaStyles.sty、images/<logo>.png
 *
 * logo 的文件名不是随便取的：cls 的 `\maketitle` 里写死了
 * `\includegraphics[width=4.0cm]{2026_04_30_17_10_02.png}`，而 guaStyles.sty 把
 * `images/` 放进了 `\graphicspath`，所以它必须叫这个名字、放在 images/ 下。
 *
 * 资产有两个来源，按序尝试：
 *   1. skill 的 assets（文件名带 `.txt` 后缀，落盘时要剥掉）：
 *        <source>/template/guaLearningPlan.cls.txt
 *        <source>/template/guaStyles.sty.txt
 *        <source>/images/<logo>.png
 *   2. 真实的模板目录（文件名就是原名）：
 *        <fallback>/guaLearningPlan.cls, guaStyles.sty, images/<logo>.png
 *
 * 已存在的目标文件一律**不覆盖**：用户改过的 cls 是他的资产，插件只负责补齐缺失。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { layout } = require('./paths.cjs');

/** cls 里写死的 logo 文件名。 */
const LOGO_FILE = '2026_04_30_17_10_02.png';
/** guaExam 页脚（mobile 模式）引用的第二张图（决策 4，2026-12-23）。 */
const EXAM_IMAGE_FILE = '2026_04_26_09_46_35.png';
/** 导出模板白名单（决策 4）：暂不新增 guaExercise。 */
const TEMPLATE_NAMES = ['guaLearningPlan', 'guaExam'];

/** 必需资产：目标相对路径 + 候选来源相对路径（按序）。 */
const REQUIRED = [
    {
        key: 'cls',
        target: 'guaLearningPlan.cls',
        candidates: ['template/guaLearningPlan.cls.txt', 'template/guaLearningPlan.cls', 'guaLearningPlan.cls', 'guaLearningPlan.cls.txt']
    },
    {
        key: 'sty',
        target: 'guaStyles.sty',
        candidates: ['template/guaStyles.sty.txt', 'template/guaStyles.sty', 'guaStyles.sty', 'guaStyles.sty.txt']
    },
    {
        key: 'logo',
        target: path.join('images', LOGO_FILE),
        candidates: [path.join('images', LOGO_FILE), LOGO_FILE]
    },
    {
        key: 'examCls',
        target: 'guaExam.cls',
        candidates: ['template/guaExam.cls.txt', 'template/guaExam.cls', 'guaExam.cls', 'guaExam.cls.txt']
    },
    {
        key: 'examImage',
        target: path.join('images', EXAM_IMAGE_FILE),
        candidates: [path.join('images', EXAM_IMAGE_FILE), EXAM_IMAGE_FILE]
    }
];

/**
 * 在一个来源目录里找一件资产。
 * @param source 来源目录。
 * @param entry REQUIRED 里的一项。
 * @returns {string|null} 找到的绝对路径。
 */
function findInSource(source, entry) {
    for (const relative of entry.candidates) {
        const candidate = path.join(source, relative);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    return null;
}

/**
 * 探测一个来源目录能提供哪些资产。
 * @param source 来源目录。
 * @returns {{source: string, found: object}|null} 一件都没有时返回 null。
 */
function probeSource(source) {
    if (typeof source !== 'string' || source === '' || !fs.existsSync(source)) return null;
    const found = {};
    for (const entry of REQUIRED) {
        const hit = findInSource(source, entry);
        if (hit !== null) found[entry.key] = hit;
    }
    return Object.keys(found).length === 0 ? null : { source, found };
}

/** 按配置顺序列出所有可用来源。 */
function probeSources(config) {
    /**
     * 来源顺序：配置的（你自己的模板 / skill 资产）→ 配置里的备用目录 → **插件自带的 templates/**。
     *
     * 最后那个兜底是为了"把插件分享给别人"：对方机器上不会有你的 skill 资产与个人模板目录，
     * 有了包内这份（cls / sty / logo），预览与导出开箱就能编译。
     */
    const order = [
        config.templateSource,
        ...(config.templateFallbacks ?? []),
        path.join(__dirname, '..', '..', 'templates')
    ];
    const probed = [];
    for (const source of order) {
        const hit = probeSource(source);
        if (hit !== null) probed.push(hit);
    }
    return probed;
}

/**
 * 保证 `<题库根>/templates/` 齐全；缺失的从来源补齐。
 * @param root 题库根。
 * @param config 归一后的配置。
 * @returns {{ok: boolean, dir: string, files: object, missing: string[], synced: string[], sources: string[]}}
 */
function ensureTemplates(root, config) {
    const dirs = layout(root);
    fs.mkdirSync(path.join(dirs.templates, 'images'), { recursive: true });

    const sources = probeSources(config);
    const files = {};
    const missing = [];
    const synced = [];

    for (const entry of REQUIRED) {
        const target = path.join(dirs.templates, entry.target);
        files[entry.key] = target;

        if (fs.existsSync(target)) continue;

        const provider = sources.find((candidate) => candidate.found[entry.key] !== undefined);
        if (provider === undefined) {
            missing.push(entry.target);
            continue;
        }

        fs.mkdirSync(path.dirname(target), { recursive: true });
        // 原子落盘：先写同目录临时文件再 rename，避免半截文件被 xelatex 读到。
        const temp = `${target}.tmp-${process.pid}`;
        fs.copyFileSync(provider.found[entry.key], temp);
        fs.renameSync(temp, target);
        synced.push(entry.target);
    }

    return {
        ok: missing.length === 0,
        dir: dirs.templates,
        files,
        missing,
        synced,
        sources: sources.map((candidate) => candidate.source)
    };
}

/**
 * 模板内容的指纹（进预览缓存 key：改了 cls，所有缓存自动失效）。
 * @param files ensureTemplates 返回的 files。
 * @returns {string} 十六进制摘要；文件缺失的部分记为 missing。
 */
function templatesHash(files) {
    const hash = crypto.createHash('sha256');
    for (const key of ['cls', 'sty', 'logo', 'examCls', 'examImage']) {
        const file = files?.[key];
        hash.update(`${key}:`);
        if (typeof file === 'string' && fs.existsSync(file)) {
            hash.update(fs.readFileSync(file));
        } else {
            hash.update('missing');
        }
        hash.update('\n');
    }
    return hash.digest('hex');
}

module.exports = { LOGO_FILE, EXAM_IMAGE_FILE, TEMPLATE_NAMES, REQUIRED, probeSource, probeSources, ensureTemplates, templatesHash };
