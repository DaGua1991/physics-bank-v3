/**
 * 「整理单位 / 公式规范化」这一步。
 *
 * **按用户 `qwen3-物理量规范化` 工具的做法来做**（源文件：`prompt_system.txt`、
 * `run_norm.py`、`qwen3-物理量规范化-说明.md`），规则与后处理都在 `norm.cjs` 里，
 * 本文件只负责"怎么调模型"：
 *
 *   - 提示词：`norm.SYSTEM_PROMPT`（`prompt_system.txt` 逐字照抄，也可由配置覆盖）；
 *   - 调用：`/api/chat`，system 角色放提示词、user 放正文（与源脚本一致）；
 *   - 参数：`temperature=0`、`top_p=1.0`、`repeat_penalty=1.0`、`num_ctx=8192`、
 *     `think=false`——源脚本说明里写明"格式化是确定性任务"，这些参数是配套的；
 *   - 收尾：`fix_units(tidy_math) → autowrap → restore_lines`（顺序与源脚本一致）；
 *   - 自检：源脚本那五重校验，结论照实回报，绝不静默采用。
 *
 * 与旧实现的差别：旧版是 `/api/generate` + 自己写的一段规则，保真校验也是继承来的；
 * 现在整条链与用户工具对齐。
 */

const norm = require('./norm.cjs');

/** 默认整理模型（用户指定）。 */
const DEFAULT_POLISH_MODEL = 'qwen3:1.7b';

/** 源脚本的采样参数：格式化是确定性任务，必须贪心。 */
const POLISH_OPTIONS = {
    temperature: 0,
    top_p: 1.0,
    repeat_penalty: 1.0
};

/** 源脚本用的上下文长度。 */
const DEFAULT_POLISH_NUM_CTX = 8192;

/**
 * 整理一段文本（调模型 + 确定性收尾 + 自检）。
 *
 * @param ollama Ollama 客户端。
 * @param options.text 输入正文。
 * @param options.model 模型名（默认 qwen3:1.7b）。
 * @param options.system 系统提示词（默认 `norm.SYSTEM_PROMPT`）。
 * @param options.numCtx 上下文长度（默认 8192）。
 * @param options.think 思考档位（默认 false，见源脚本说明）。
 * @param options.autofix 是否自动补包漏量（默认开）。
 * @param options.keepLines 是否按输入行结构还原（默认开）。
 * @param options.keepAlive keep_alive。
 * @param options.timeoutMs 超时。
 * @returns {Promise<{text: string, raw: string, verdict: string, reason: string|null, problems: string[], fixed: object, model: string, stats: object}>}
 */
async function polishText(ollama, options = {}) {
    const source = String(options.text ?? '');
    const model = typeof options.model === 'string' && options.model !== ''
        ? options.model
        : DEFAULT_POLISH_MODEL;
    const system = typeof options.system === 'string' && options.system.trim() !== ''
        ? options.system
        : norm.SYSTEM_PROMPT;

    const response = await ollama.chat({
        model,
        system,
        prompt: source,
        options: POLISH_OPTIONS,
        numCtx: options.numCtx ?? DEFAULT_POLISH_NUM_CTX,
        think: options.think ?? false,
        keepAlive: options.keepAlive,
        signal: options.signal ?? AbortSignal.timeout(Number(options.timeoutMs) || 180000)
    });

    const raw = response.text ?? '';
    // 确定性收尾（顺序与 run_norm.py 主流程一致）
    const processed = norm.postProcess(source, raw, {
        autofix: options.autofix !== false,
        keepLines: options.keepLines !== false
    });
    // 本项目新增的一条兜底：数字紧跟 \mathrm 而缺 \, 时补上
    const text = norm.normalizeUnitSpacing(processed.text);
    // 五重自检（数字 / 公式结构 / 段落数 / 中文骨架 / 漏包）
    const problems = norm.check(source, text);

    return {
        text,
        raw,
        verdict: problems.length === 0 ? 'ok' : 'warn',
        // 界面只需要一句人话，细节仍在 problems 里
        reason: problems.length === 0 ? null : problems[0],
        problems,
        fixed: processed.fixed,
        model,
        stats: response.stats
    };
}

module.exports = {
    /** 整理用的系统提示词（= `prompt_system.txt` 逐字照抄）。 */
    POLISH_PROMPT: norm.SYSTEM_PROMPT,
    DEFAULT_POLISH_MODEL,
    POLISH_OPTIONS,
    DEFAULT_POLISH_NUM_CTX,
    polishText
};
