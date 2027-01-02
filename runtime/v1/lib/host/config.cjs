'use strict';

/**
 * 插件配置的解析与归一。
 *
 * 配置有两个来源，按优先级：
 *   1. profile 的 `cordis.patch.yml` 里这一行的 config（用户在 GUI 配置页改的就是它，
 *      写入由 @deepseek-ai/dsh-config-editor 负责，本插件只读）；
 *   2. 这里的 DEFAULT_CONFIG。
 *
 * 只做浅层归一：把 `~` 展开成 home、补上缺省的子对象。未知键原样保留，
 * 这样 profile 里写错字段名不会让插件启动失败。
 */

const os = require('node:os');
const path = require('node:path');
const configStore = require('../../../config-store.cjs');

/** 默认配置。配置页的字段与这里一一对应。 */
const DEFAULT_CONFIG = {
    /** 题库根目录。`~` 会被展开。 */
    bankRoot: configStore.resolveBankRoot() || configStore.suggestedBankRoot(),
    /** 开启后用当前会话的工作目录：`<session.header.cwd>/physics-bank`。 */
    followSessionWorkspace: false,
    /** gua 模板资产来源（skill 的 assets 目录：template/*.txt + images/）。 */
    templateSource: '~/.workbuddy/skills/gua-learningplan-organizer/assets',
    /**
     * 备用模板来源（真实的 .cls/.sty 目录），按序尝试。
     *
     * 留空即可：插件自带 `templates/`（cls / sty / logo）作为最后兜底，开箱可用。
     * 想优先用自己目录里的模板，就在这里填（本地配置里填，不要写进代码）。
     */
    templateFallbacks: [],
    /**
     * OCR（本地 Ollama）。
     *
     * 只保留"当使用者"需要的项：进程管理 / 租约 / 模型切换由 dsh-ollama-ocr 负责，
     * 本插件不重复（两边都去拉进程、卸模型只会互相打架）。
     */
    ocr: {
        provider: 'ollama',
        host: '127.0.0.1',
        port: 11434,
        /** 显式端点；留空则由 host:port 拼出。 */
        endpoint: '',
        model: 'glm-ocr',
        polishModel: 'qwen3:1.7b',
        keepAlive: '30m',
        /** 单张图识别的超时。 */
        timeoutMs: 180000,
        /** 0 = 用模型默认上下文长度。 */
        numCtx: 0,
        /**
         * 整理（物理量规范化）用的上下文长度。
         * 默认 8192——与用户 `run_norm.py` 的 `num_ctx` 一致。
         */
        polishNumCtx: 8192,
        /**
         * 整理的系统提示词；留空用内置（即 `prompt_system.txt` 逐字照抄的那份）。
         * 想改提示词优先改内置常量（`src/host/norm.cjs` 的 `SYSTEM_PROMPT`），
         * 这样与用户工具的"提示词唯一真源"保持一处维护。
         */
        polishPrompt: '',
        /**
         * 整理时开不开思考链；默认 false（源脚本也是 false：格式化任务不需要，更慢更不稳）。
         * 实测 qwen3:1.7b：false 2.5s；'low' 24.2s 且丢了 \mathrm；true 10.2s 几乎没改。
         */
        polishThink: false,
        /** 识别提示词；留空用内置（glm-ocr 会用它的固定提示词，见 ollama.fixedPromptFor）。 */
        prompt: ''
    },
    /**
     * 版面分析（正文宽度自动标定 + 题图区域识别 + 倾斜校正）。
     *
     * 算法是用户 `图片版面分析/layout_probe.py` 的原样继承（见 `src/host/layout/`），
     * 跑在 **Python + Pillow** 上；拿不到就如实报不可用，手动拖框那条路不受影响。
     */
    layout: {
        /** Python 解释器；留空则自动找（DSH 自带的运行时优先）。 */
        python: '',
        /** 分析前把图缩到多宽（脚本默认 1600，坐标会换算回原图）。 */
        maxWidth: 1600,
        /** 单张分析超时（脚本实测约 150ms/张）。 */
        timeoutMs: 60000
    },
    /** 预览（= 编译校验）。 */
    preview: {
        /**
         * pdftoppm 在本机不存在，栅格化走 Ghostscript。
         *
         * **300 dpi**：预览是要拿来核对版式的（字距、上下标、单位写法），150 dpi 放大看就糊。
         * 代价是 PNG 大一点、gs 慢一点（实测可接受）；缓存键里含 dpi，所以改这个不会读到旧图。
         */
        dpi: 300,
        timeoutMs: 20000,
        gsTimeoutMs: 20000,
        /** `_preview/` 下保留的缓存目录数。 */
        cacheSize: 128,
        /** 超过这个天数的预览目录直接清掉（即使份数没超）；0 = 不按时间清。 */
        maxAgeDays: 7
    },
    /** 导出。 */
    build: {
        outDir: 'build',
        printAnswer: false
    },
    /**
     * 本地识别：发给模型前把图缩到长边多少像素（增强识别不受影响，仍用放大后的图）。
     * 实测 9.3MB → 739KB，耗时 82ms，模型前向明显更省时间。
     */
    maxEdge: 1300
};

/**
 * 展开 `~` 与 `~/…`。
 * @param value 原始路径。
 * @returns {string} 展开后的路径（非字符串原样返回）。
 */
function expandHome(value) {
    if (typeof value !== 'string' || value === '') return value;
    if (value === '~') return (process.env.HOME || process.env.USERPROFILE || '');
    if (value.startsWith('~/')) return path.join((process.env.HOME || process.env.USERPROFILE || ''), value.slice(2));
    return value;
}

/** 只对「普通对象」做深合并：数组与标量整体替换。 */
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 深合并（patch 覆盖 base），返回新对象。
 * @param base 基线。
 * @param patch 覆盖项。
 * @returns {object} 合并结果。
 */
function deepMerge(base, patch) {
    const out = Array.isArray(base) ? base.slice() : { ...base };
    if (!isPlainObject(patch)) return out;
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
    }
    return out;
}

/**
 * 归一插件配置。
 * @param config Loader 传进来的行配置（可能为 undefined）。
 * @returns {object} 归一后的配置（bankRoot 等已是绝对路径）。
 */
function resolveConfig(config) {
    const merged = deepMerge(DEFAULT_CONFIG, config ?? {});
    merged.bankRoot = expandHome(merged.bankRoot);
    merged.templateSource = expandHome(merged.templateSource);
    // ⚠️ 用户把列表写成标量（`templateFallbacks: /x`）时，`.map` 会抛 TypeError →
    //    apply() 挂掉 → 整个插件激活失败（所有路由 404，且没有明显报错）。一律兜底成数组。
    merged.templateFallbacks = (Array.isArray(merged.templateFallbacks) ? merged.templateFallbacks : []).map(expandHome);
    return merged;
}

module.exports = { DEFAULT_CONFIG, resolveConfig, expandHome, deepMerge };
