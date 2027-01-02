/**
 * 答案投影（M2 · 唯一实现，技术文档 §4.5 / §5.5）。
 * 规则：可见 = 管理员/教师恒可见；学生 = 所属老师启用 且 按卷覆盖（按卷优先于统一开关）。
 * 不可见时删除 answer / analysis / answerSource 三个键（不是置空）。
 */

const ANSWER_KEYS = ['answer', 'analysis', 'answerSource'];

/**
 * 判定当前观察者能否看到答案。
 * @param {{user: object, teacher?: object|null}} viewer user 为登录用户记录；teacher 为学生的所属老师记录（可缺省，缺省时视为无老师）
 * @param {{publish?: {answerOverride?: string}}=} paper 试卷上下文（可选）
 */
export function resolveAnswerVisible(viewer, paper) {
    const user = viewer?.user;
    if (!user) return false;
    if (user.role === 'admin' || user.role === 'teacher') return true;
    // 学生：所属老师必须存在且启用；老师被禁用/无老师 → 一律不可见（含按卷 allow）
    const teacher = viewer?.teacher ?? null;
    if (!teacher || teacher.role !== 'teacher' || teacher.status !== 'active') return false;
    const override = paper?.publish?.answerOverride ?? 'inherit';
    if (override === 'allow') return true;
    if (override === 'deny') return false;
    return teacher.studentAnswerAccess === true;
}

/** 单个题目对象：不可见时删键返回浅拷贝。 */
export function projectQuestion(question, visible) {
    if (!question || typeof question !== 'object') return question;
    const copy = { ...question };
    if (!visible) for (const key of ANSWER_KEYS) delete copy[key];
    return copy;
}

/**
 * 递归剥离 JSON 值里的答案字段（用于学生响应的兜底投影）：
 * 遇到对象删 answer/analysis/answerSource 键；数组逐项；原始值原样返回。
 * 对不含这些键的响应（如分面、元信息）零改动。
 */
export function stripAnswerFields(value) {
    if (Array.isArray(value)) {
        let changed = false;
        const mapped = value.map((item) => {
            const next = stripAnswerFields(item);
            if (next !== item) changed = true;
            return next;
        });
        return changed ? mapped : value;
    }
    if (value && typeof value === 'object') {
        let out = null;
        for (const key of Object.keys(value)) {
            if (ANSWER_KEYS.includes(key)) {
                if (out === null) out = { ...value };
                delete out[key];
                continue;
            }
            const child = value[key];
            const next = child && typeof child === 'object' ? stripAnswerFields(child) : child;
            if (next !== child) {
                if (out === null) out = { ...value };
                out[key] = next;
            }
        }
        return out === null ? value : out;
    }
    return value;
}

/** 对响应体字符串做学生投影；解析失败或非 JSON 时原样返回。 */
export function projectJsonText(text, visible) {
    if (visible) return text;
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return text;
    }
    const stripped = stripAnswerFields(parsed);
    if (stripped === parsed) return text;
    return JSON.stringify(stripped);
}

export { ANSWER_KEYS };
