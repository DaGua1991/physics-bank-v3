/**
 * 答案投影（M2 · 唯一实现；M4 修订 3：复用请求原文 + 只做答案剥离/摘要替换）。
 * 规则：可见 = 管理员/教师恒可见；学生 = 所属老师启用 且 按卷覆盖（按卷优先于统一开关）。
 * 不可见时：
 *   1) 删 answer / analysis / answerSource 三个键（不是置空）；
 *   2) excerpt 换成 excerptPublic（去答案摘要）；无 excerptPublic（旧快照）则删 excerpt（保守）；
 *   3) 响应里的 texts 映射（/physics-bank/item-texts 的 q.tex 原文）逐条剥离答案宏（CR-17 stripAnswerMacros）。
 * 可见时原样返回（学生可在原生「显示答案/解析」里在线看答案版）。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const ANSWER_KEYS = ['answer', 'analysis', 'answerSource'];

let stripFn = null;
let stripResolved = false;

/** 懒加载 CR-17 的 stripAnswerMacros（v3 indexer.cjs 导出）；不可用返回 null（调用方保守处理）。 */
function stripAnswerText(tex) {
    if (!stripResolved) {
        stripResolved = true;
        try {
            const mod = require('../../v1/lib/host/indexer.cjs');
            stripFn = typeof mod.stripAnswerMacros === 'function' ? mod.stripAnswerMacros : null;
        } catch {
            stripFn = null;
        }
    }
    if (stripFn === null) return null;
    try {
        return stripFn(tex);
    } catch {
        return null;
    }
}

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

/** 单个题目对象：不可见时删答案键并把 excerpt 换成去答案摘要。 */
export function projectQuestion(question, visible) {
    if (!question || typeof question !== 'object') return question;
    const copy = { ...question };
    const hasPublic = Object.prototype.hasOwnProperty.call(copy, 'excerptPublic');
    const publicExcerpt = copy.excerptPublic;
    if (!visible) {
        for (const key of ANSWER_KEYS) delete copy[key];
        if (hasPublic) {
            if (typeof publicExcerpt === 'string') copy.excerpt = publicExcerpt;
            else delete copy.excerpt;
        } else {
            delete copy.excerpt;
        }
    }
    delete copy.excerptPublic;
    return copy;
}

/** item-texts 的 texts 映射：逐条剥离答案宏；剥离函数不可用时置空串（保守，不泄露原文）。 */
function sanitizeTexts(texts) {
    let changed = false;
    const out = {};
    for (const [id, tex] of Object.entries(texts)) {
        if (typeof tex !== 'string') {
            out[id] = tex;
            continue;
        }
        const cleaned = stripAnswerText(tex);
        if (cleaned === null) {
            out[id] = '';
            changed = true;
            continue;
        }
        out[id] = cleaned;
        if (cleaned !== tex) changed = true;
    }
    return changed ? out : texts;
}

/**
 * 递归剥离 JSON 值里的答案（用于学生响应的兜底投影）：
 *   对象：删 answer/analysis/answerSource；excerpt 换成 excerptPublic（并删 excerptPublic）；
 *        texts 映射逐条剥答案宏；其余键递归；数组逐项；原始值原样返回。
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
        const ensure = () => {
            if (out === null) out = { ...value };
            return out;
        };
        for (const key of Object.keys(value)) {
            if (ANSWER_KEYS.includes(key)) {
                delete ensure()[key];
                continue;
            }
            if (key === 'excerptPublic') {
                const target = ensure();
                if (typeof value.excerptPublic === 'string') target.excerpt = value.excerptPublic;
                else delete target.excerpt;
                delete target.excerptPublic;
                continue;
            }
            if (key === 'texts' && value.texts && typeof value.texts === 'object' && !Array.isArray(value.texts)) {
                const sanitized = sanitizeTexts(value.texts);
                if (sanitized !== value.texts) ensure().texts = sanitized;
                continue;
            }
            const child = value[key];
            const next = child && typeof child === 'object' ? stripAnswerFields(child) : child;
            if (next !== child) ensure()[key] = next;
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
