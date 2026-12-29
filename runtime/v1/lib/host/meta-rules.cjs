/**
 * 元数据规则（题型 / 阶段 / 种类）——**工具与界面共用一份**。
 *
 * 为什么要抽出来：`tools/normalize-meta.cjs` 与「自动导入」路由都要用同一套规则，
 * 各写一份必然漂移（这个项目里已经因为"两份实现"出过字段形状不一致的事）。
 *
 * 题型判定优先级（2026-12-13 按大瓜老师要求重构）：
 *   ① TeX \section 标题（最可靠，用户文件里题型就写在 section 上）；
 *   ② 字段特征：djykh（选择题答案命令）→ 选择；djytk ≥ 2（填空答案命令）→ 实验；
 *   ③ 题干关键词兜底：选项写在题干里的选择题、无 djykh 的实验题。
 * 命令名兼容 djyytk（历史手误写法）与 djytk。
 */
const BOARD = '高中物理';
const TRACK = '高考';
const REVIEW = '已复核';

/** 与 tex-import.cjs 的 typeFromHeading 同规则（section 标题 → 题型），保持一份语义。 */
function typeFromHeading(heading) {
    const text = String(heading ?? '');
    if (/实验/.test(text)) return '实验题';
    if (/填空/.test(text)) return '填空题';
    if (/选择|单项|多项/.test(text)) return '选择题';
    if (/计算|解答|证明|论述|综合/.test(text)) return '计算题';
    return '';
}

/** 去掉 LaTeX 命令及其参数，留下可读题干（供关键词兜底，避免选项里的词干扰）。 */
function plainText(tex) {
    return String(tex ?? '')
        .replace(/% >>> physics-bank figs:end[\s\S]*?% <<< physics-bank figs:end/g, ' ')
        .replace(/\\(djykh|djyxx|djy(?:y)?tk|djyblank\w*|djykp|djyda|djyjiexi|djyproblem|djyexample|djyquestion)\s*(?:\[[^\]]*\])?(?:\{[^}]*\})?/g, ' ')
        .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, ' ')
        .replace(/\\[a-zA-Z]+/g, ' ');
}

const CHOICE_KW = /下列|以下|哪个|哪种|哪项|哪几|正确的是|不正确的是|错误的是|选项|单选|多选|选出|可能的是|判断正确/;
const EXPERIMENT_KW = /实验|测量|测定|探究|验证|器材|读数|螺旋测微|游标卡尺|光电门|打点计时|某同学|某小组|实验小组|数据记录/;

/**
 * 题型判定：section 标题优先 → 字段特征 → 题干关键词兜底。
 *
 * @param tex 片段正文。
 * @param options.heading 该片段所属 \section 标题（有就优先用它）。
 * @returns {{ type: string|null, why: string, source: string, confidence: string }}
 *   type 为 null 表示"证据不足，保留原值"。
 */
function detectType(tex, options = {}) {
    const text = String(tex ?? '');
    const heading = typeof options.heading === 'string' ? options.heading : '';

    // ① section 标题优先
    const fromHeading = typeFromHeading(heading);
    if (fromHeading !== '') {
        return { type: fromHeading, why: `section 标题「${heading.slice(0, 24)}」`, source: 'heading', confidence: 'high' };
    }

    // 字段统计（djyytk 兼容为 djytk）
    const djykhCount = (text.match(/\\djykh\s*\{/g) ?? []).length;
    const djyxxCount = (text.match(/\\djyxx\s*\{/g) ?? []).length;
    const djytkCount = (text.match(/\\djy(?:y)?tk\s*\{/g) ?? []).length;
    const hasEnumerate = /\\begin\{enumerate\}/.test(text);
    const plain = plainText(text);
    const choiceWord = CHOICE_KW.test(plain);
    const experimentWord = EXPERIMENT_KW.test(plain);

    // ② djykh = 选择题答案命令（无 djytk 时是强特征；选项 djyxx 可能写在图里而缺省）
    if (djykhCount > 0 && djytkCount === 0) {
        return {
            type: '选择题',
            why: `djykh×${djykhCount}（选择题答案命令，djyxx×${djyxxCount}）`,
            source: 'field', confidence: 'high'
        };
    }

    // ③ djytk ≥ 2 → 实验题（用户规则：≥2 条填空小问即判实验题）
    if (djytkCount >= 2 && djykhCount === 0) {
        return { type: '实验题', why: `djytk×${djytkCount}≥2（多填空小问）`, source: 'field', confidence: 'high' };
    }

    // ④ djykh 与 djytk 并存（罕见）：按填空数决定，≥2 归实验
    if (djykhCount > 0 && djytkCount > 0) {
        if (djytkCount >= 2) {
            return { type: '实验题', why: `djykh×${djykhCount} + djytk×${djytkCount}≥2`, source: 'field', confidence: 'medium' };
        }
        return { type: '选择题', why: `djykh×${djykhCount} + djytk×${djytkCount}`, source: 'field', confidence: 'medium' };
    }

    // ⑤ djytk = 1 且无 djykh：靠题干实验关键词，否则证据不足保留原值
    if (djytkCount === 1) {
        if (experimentWord) {
            return { type: '实验题', why: `djytk×1 + 题干实验特征`, source: 'mixed', confidence: 'medium' };
        }
        return { type: null, why: `djytk×1 但无实验关键词，保留原值`, source: 'mixed', confidence: 'low' };
    }

    // ⑥ 无 djykh 也无 djytk（用户规则：大概率计算题；选项/实验写题干里的用关键词纠正）
    if (choiceWord && !experimentWord) {
        return { type: '选择题', why: '题干含选择特征（选项写在题干里）', source: 'content', confidence: 'medium' };
    }
    if (experimentWord) {
        return { type: '实验题', why: '题干含实验特征（无 djytk）', source: 'content', confidence: 'medium' };
    }
    return {
        type: '计算题',
        why: `无 djykh / djytk${hasEnumerate ? '，有 enumerate 小问' : ''}`,
        source: 'content', confidence: hasEnumerate ? 'high' : 'medium'
    };
}

/**
 * 阶段：`source` 里的周数 ≤ cut → 一轮，> cut → 二轮；解析不出返回 null。
 * @param source 来源（文件名标题）。
 * @param cut 分界周（默认 24）。
 */
function detectStage(source, cut = 24) {
    const match = /^\s*(\d+)\s*周/.exec(String(source ?? ''));
    if (match === null) return null;
    return Number(match[1]) <= cut ? '一轮' : '二轮';
}

/** 种类：实验题 → 实验，其余 → 理论。 */
function kindOf(type) {
    return type === '实验题' ? '实验' : '理论';
}

/**
 * 给一条题目算出"规范化后的元数据"（不改知识点，也不改其它字段）。
 * @param meta 现有 meta。
 * @param tex 片段正文。
 * @param options.stageForce 强制阶段（如 '一轮'）；给了就忽略周数。
 * @param options.stageCut 周数分界（默认 24）。
 * @param options.heading 片段所属 \section 标题；给了就优先按其判题型。
 */
function normalizeMeta(meta, tex, { stageForce = '', stageCut = 24, heading = '' } = {}) {
    const next = { ...meta, board: BOARD, track: TRACK, review: REVIEW };
    const detected = detectType(tex, { heading });

    // 题型：section 命中 > 已有值（section/手选结果）> 强字段特征 > 题干兜底
    if (detected.source === 'heading' && detected.type !== null) {
        next.type = detected.type;
    } else if (!String(meta.type ?? '').trim() || detected.source === 'field') {
        if (detected.type !== null) next.type = detected.type;
    }
    // 其余情况（已有 type 且只有 content/mixed/medium 证据）保留原值，避免误覆盖人工判断。

    const stage = stageForce !== '' ? stageForce : detectStage(meta.source, stageCut);
    if (stage !== null) next.stage = stage;
    next.kind = kindOf(next.type);
    // 旧数据/直接改元数据时也保证 answerSource 有确定值；显式 ai/mixed 不覆盖。
    if (['human', 'ai', 'mixed'].includes(next.answerSource)) {
        // 保留显式来源
    } else {
        next.answerSource = String(next.answer ?? '').trim() !== '' || String(next.analysis ?? '').trim() !== '' ? 'human' : '';
    }
    return { next, detected, stage };
}

module.exports = { BOARD, TRACK, REVIEW, typeFromHeading, detectType, detectStage, kindOf, normalizeMeta };
