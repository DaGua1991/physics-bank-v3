/**
 * 考试阅卷 · 分数引擎（纯函数）。
 *
 * 依据：docs/EXAM-GRADING-DEV-SPEC-20261225.md §7。
 * 约束：无 I/O、无依赖、不读环境变量；所有函数可单测、可复算。
 * 计分一律以 0.5 分为最小单位的整数运算，避免浮点误差。
 */

/** 及格线 / 优秀线（占总分比例，集中在此常量，界面展示与此一致）。 */
export const PASS_LINE = 0.6;
export const EXCELLENT_LINE = 0.85;
/** 判为「低置信」需要进人工队列的阈值（§7.6）。 */
export const LOW_CONFIDENCE = 0.7;
/** 分组区分度的高/低分组比例（前 27% / 后 27%）。 */
export const DISC_GROUP_RATIO = 0.27;

const OBJECTIVE_TYPES = new Set(['选择题', '填空题']);

export function isObjectiveType(type) {
    return OBJECTIVE_TYPES.has(String(type ?? ''));
}

/** 四舍五入到 0.5 分（整数半分运算）。 */
function roundHalf(value) {
    return Math.round(value * 2) / 2;
}

/**
 * 小问满分拆分（§7.1）。
 * @param {number} score 题级分值（0.5 步进）
 * @param {number} n 小问数（>=1 整数）
 * @returns {number[]} 各小问满分，最后一位吸收余数，Σ === score
 */
export function splitScore(score, n) {
    const count = Number.isInteger(n) && n > 0 ? n : 1;
    const totalUnits = Math.round(Number(score) * 2);
    if (!Number.isFinite(totalUnits) || totalUnits < 0) return Array.from({ length: count }, () => 0);
    const baseUnits = Math.floor(totalUnits / count);
    const out = [];
    for (let i = 0; i < count - 1; i += 1) out.push(baseUnits / 2);
    out.push((totalUnits - baseUnits * (count - 1)) / 2);
    return out;
}

/**
 * 选择题作答 → 选项字母集合（升序去重，A–H）。
 * 去掉 $、LaTeX 包裹命令（取花括号内文本）、空白与标点后提取字母。
 */
export function extractLetters(text) {
    let value = String(text ?? '');
    if (value === '') return [];
    value = value.replace(/\\(?:mathrm|text|mathbf|textbf|rm|bf|it)\s*\{([^{}]*)\}/g, '$1');
    value = value.replace(/\\[a-zA-Z]+\s*/g, ' ');
    value = value.replace(/[\s$，,。.、；;：:（）()【】[\]{}|/\\_-]/g, '');
    const letters = new Set();
    for (const ch of value.toUpperCase()) {
        if (ch >= 'A' && ch <= 'H') letters.add(ch);
    }
    return [...letters].sort();
}

/**
 * 填空题作答归一化（§7.2）：NFKC、去 $ 与常见排版命令、去全部空白。
 */
export function normalizeFill(text) {
    let value = String(text ?? '');
    if (value === '') return '';
    try { value = value.normalize('NFKC'); } catch { /* 老环境无 NFKC */ }
    value = value.replace(/\\(?:left|right|quad|qquad|,|;|!|:|\s)/g, '');
    value = value.replace(/\\(?:mathrm|text|mathbf|rm|bf|it)\s*\{([^{}]*)\}/g, '$1');
    value = value.replace(/\$/g, '');
    value = value.replace(/\s+/g, '');
    return value;
}

const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export function isPureNumber(text) {
    return NUMBER_RE.test(String(text ?? ''));
}

/** 数值等价容差：|a-b| ≤ 1e-6 × max(1, |b|)。 */
export function numbersClose(a, b) {
    const x = Number(a);
    const y = Number(b);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(y));
}

/** 从一个冻结 key 的小问里取标准答案行（第一条 kind==='answer' 且非空的 text）。 */
export function keyAnswerText(keySub) {
    const lines = Array.isArray(keySub?.lines) ? keySub.lines : [];
    const hit = lines.find((line) => line && line.kind === 'answer' && String(line.text ?? '').trim() !== '');
    return hit ? String(hit.text) : '';
}

/** 冻结 key 某小问的得分点 ref 集合（is_point===true 且带 ref）。 */
export function keyPointRefs(keySub) {
    const lines = Array.isArray(keySub?.lines) ? keySub.lines : [];
    const refs = new Set();
    for (const line of lines) {
        if (line && line.is_point === true && line.ref !== undefined && line.ref !== null && String(line.ref) !== '') {
            refs.add(String(line.ref));
        }
    }
    return refs;
}

function fillMatches(studentNorm, keySub) {
    if (studentNorm === '') return false;
    const candidates = [];
    const answer = keyAnswerText(keySub);
    if (answer !== '') candidates.push(normalizeFill(answer));
    const accept = [];
    for (const line of Array.isArray(keySub?.lines) ? keySub.lines : []) {
        if (line && Array.isArray(line.accept)) accept.push(...line.accept);
    }
    if (Array.isArray(keySub?.accept)) accept.push(...keySub.accept);
    for (const item of accept) {
        const norm = normalizeFill(item);
        if (norm !== '') candidates.push(norm);
    }
    for (const candidate of candidates) {
        if (studentNorm === candidate) return true;
        if (isPureNumber(studentNorm) && isPureNumber(candidate) && numbersClose(studentNorm, candidate)) return true;
    }
    return false;
}

/**
 * 客观题本地比对（§7.2）。绝不采信模型判定，只取模型转写的 student_answer。
 *
 * @param {object} judgment 模型/转写判定（kc.judgment/3），只读 subs[].sub / student_answer
 * @param {object} frozenKey 冻结 key（kc.answer_key/1，含 subs[].lines[]）
 * @param {{max:number, subsMax?:Array<{sub:string,max:number}>, type?:string}} config
 * @returns {{subs:Array, verdict:string, score:number, max:number, abnormal:boolean, abnormalReason:string|null}}
 */
export function judgeObjective(judgment, frozenKey, config = {}) {
    const keySubs = Array.isArray(frozenKey?.subs) ? frozenKey.subs : [];
    const max = Number(config.max ?? 0);
    const bankType = String(config.type ?? frozenKey?.bank_type ?? '');
    const isChoice = bankType === '选择题';
    const subsMax = Array.isArray(config.subsMax) && config.subsMax.length > 0 ? config.subsMax : null;
    const jSubs = Array.isArray(judgment?.subs) ? judgment.subs : [];
    const bySub = new Map(jSubs.map((item) => [String(item?.sub ?? ''), item]));
    const out = [];
    let abnormal = false;
    let abnormalReason = null;
    let allCorrect = keySubs.length > 0;
    let allBlank = keySubs.length > 0;

    keySubs.forEach((keySub, index) => {
        const subId = String(keySub?.sub ?? index + 1);
        const snapshot = subsMax ? subsMax.find((item) => String(item.sub) === subId) : null;
        const subMaxRaw = snapshot ? Number(snapshot.max) : (subsMax ? 0 : splitScore(max, keySubs.length)[index]);
        const subMax = Number.isFinite(subMaxRaw) ? Math.max(0, subMaxRaw) : 0;
        const js = bySub.get(subId);
        const rawAnswer = js && js.student_answer !== undefined && js.student_answer !== null ? String(js.student_answer).trim() : '';
        let verdict = 'wrong';
        let score = 0;
        let subAbnormal = false;

        if (!js) {
            // 判定缺该小问：按空白 0 分，并标异常（缺小问）
            verdict = 'blank';
            subAbnormal = true;
            abnormal = true;
            abnormalReason = abnormalReason || 'missing-sub';
            allCorrect = false;
        } else if (rawAnswer === '') {
            verdict = 'blank';
            allCorrect = false;
        } else if (isChoice) {
            const student = extractLetters(rawAnswer);
            const standard = extractLetters(keyAnswerText(keySub));
            if (student.length === 0) {
                verdict = 'wrong';
                subAbnormal = true;
                abnormal = true;
                abnormalReason = abnormalReason || 'unreadable';
            } else if (standard.length > 0 && student.join('') === standard.join('')) {
                verdict = 'correct';
                score = subMax;
            } else {
                verdict = 'wrong';
            }
            allBlank = false;
        } else {
            const student = normalizeFill(rawAnswer);
            if (student === '') {
                verdict = 'blank';
                allCorrect = false;
            } else if (fillMatches(student, keySub)) {
                verdict = 'correct';
                score = subMax;
            } else {
                verdict = 'wrong';
            }
            allBlank = false;
        }
        if (!(verdict === 'correct') && verdict !== 'blank') allBlank = false;
        if (verdict !== 'correct') allCorrect = false;
        const row = { sub: subId, max: subMax, studentAnswer: rawAnswer, verdict, score };
        if (subAbnormal) row.abnormal = true;
        out.push(row);
    });

    const score = roundHalf(out.reduce((sum, item) => sum + item.score, 0));
    const totalMax = roundHalf(out.reduce((sum, item) => sum + item.max, 0));
    let verdict = 'wrong';
    if (out.length > 0 && allCorrect) verdict = 'correct';
    else if (out.length > 0 && allBlank) verdict = 'blank';
    else if (score > 0) verdict = 'partial';
    return { subs: out, verdict, score: Math.min(score, totalMax), max: totalMax, abnormal, abnormalReason };
}

/**
 * 主观题 AI 判定 → 题级/小问分数（§7.3）。
 *
 * @param {object} judgment kc.judgment/3
 * @param {Array<{sub:string,max:number}>} snapshotSubs 锁定快照里的小问满分
 * @param {object} frozenKey 冻结 key
 */
export function scoreSubjective(judgment, snapshotSubs, frozenKey) {
    const snapshot = Array.isArray(snapshotSubs) ? snapshotSubs : [];
    const keySubs = Array.isArray(frozenKey?.subs) ? frozenKey.subs : [];
    const jSubs = Array.isArray(judgment?.subs) ? judgment.subs : [];
    const out = [];
    const flags = Array.isArray(judgment?.flags) ? [...judgment.flags] : [];
    let allCorrect = snapshot.length > 0;
    let allBlank = snapshot.length > 0;

    snapshot.forEach((snap) => {
        const subId = String(snap.sub);
        const max = Math.max(0, Number(snap.max) || 0);
        const js = jSubs.find((item) => String(item?.sub ?? '') === subId);
        const keySub = keySubs.find((item) => String(item?.sub ?? '') === subId);
        if (!js) {
            if (!flags.includes('sub-missing')) flags.push('sub-missing');
            allCorrect = false;
            allBlank = false;
            out.push({ sub: subId, max, verdict: 'missing', score: 0, studentAnswer: '', matchedRefs: [], breakAt: null, errorTag: null });
            return;
        }
        const verdictRaw = String(js.verdict ?? '').toLowerCase();
        const studentAnswer = js.student_answer === undefined || js.student_answer === null ? '' : String(js.student_answer);
        const matchedRefs = Array.isArray(js.matched_refs) ? js.matched_refs.map((ref) => String(ref)) : [];
        let verdict = 'wrong';
        let score = 0;
        if (verdictRaw === 'correct') {
            verdict = 'correct';
            score = max;
        } else if (verdictRaw === 'blank') {
            verdict = 'blank';
            score = 0;
            allCorrect = false;
        } else {
            // wrong（或其它非三态）按得分点覆盖率折算
            verdict = verdictRaw === 'partial' ? 'partial' : 'wrong';
            const points = keySub ? keyPointRefs(keySub) : new Set();
            if (points.size > 0) {
                const hits = new Set(matchedRefs.filter((ref) => points.has(ref)));
                score = hits.size > 0 ? roundHalf(max * hits.size / points.size) : 0;
                score = Math.min(score, max);
            }
        }
        if (verdict !== 'correct') allCorrect = false;
        if (verdict !== 'blank') allBlank = false;
        out.push({
            sub: subId, max, verdict, score, studentAnswer, matchedRefs,
            breakAt: js.break_at ?? null, errorTag: js.error_tag ?? null
        });
    });

    let score = roundHalf(out.reduce((sum, item) => sum + item.score, 0));
    const totalMax = roundHalf(out.reduce((sum, item) => sum + item.max, 0));
    score = Math.min(score, totalMax);
    let verdict = 'wrong';
    if (out.length > 0 && allCorrect) verdict = 'correct';
    else if (out.length > 0 && allBlank) verdict = 'blank';
    else if (score > 0) verdict = 'partial';
    return {
        subs: out, verdict, score, max: totalMax,
        needsHuman: judgment?.needs_human === true,
        confidence: judgment?.confidence ?? null,
        legibility: judgment?.legibility ?? null,
        flags
    };
}

/** 人工题级分派生 verdict：满分 correct、0 wrong、其余 partial。 */
export function verdictOfScore(score, max) {
    const s = Number(score);
    const m = Number(max);
    if (!Number.isFinite(s) || !Number.isFinite(m)) return 'wrong';
    if (s >= m && m > 0) return 'correct';
    if (s <= 0) return 'wrong';
    return 'partial';
}

/**
 * 单题最终分解析（§7.5）：manual > objective > ai > none。
 *
 * @param {{manual?:object|null, objective?:object|null, ai?:object|null, max:number}} input
 */
export function resolveItem({ manual = null, objective = null, ai = null, max = 0 } = {}) {
    const maxScore = Math.max(0, Number(max) || 0);
    if (manual && Number.isFinite(Number(manual.score))) {
        const score = Math.min(maxScore, Math.max(0, Number(manual.score)));
        return {
            source: 'manual', score, max: maxScore, verdict: verdictOfScore(score, maxScore),
            needsHuman: false, flags: [], subs: ai?.subs ?? objective?.subs ?? [],
            manual: { score, comment: manual.comment ?? '', by: manual.by ?? '', at: manual.at ?? null },
            errorTag: ai?.errorTag ?? null
        };
    }
    if (objective) {
        return {
            source: 'objective', score: Math.min(maxScore, Number(objective.score) || 0), max: maxScore,
            verdict: objective.verdict ?? verdictOfScore(objective.score, maxScore),
            needsHuman: false, flags: objective.abnormal ? ['objective-abnormal'] : [],
            subs: objective.subs ?? [], manual: null, errorTag: null,
            abnormal: objective.abnormal === true, abnormalReason: objective.abnormalReason ?? null
        };
    }
    if (ai) {
        return {
            source: 'ai', score: Math.min(maxScore, Number(ai.score) || 0), max: maxScore,
            verdict: ai.verdict ?? verdictOfScore(ai.score, maxScore),
            needsHuman: ai.needsHuman === true, flags: ai.flags ?? [], subs: ai.subs ?? [],
            manual: null, confidence: ai.confidence ?? null, legibility: ai.legibility ?? null,
            breakAt: ai.breakAt ?? null, errorTag: ai.errorTag ?? null
        };
    }
    return { source: 'none', score: 0, max: maxScore, verdict: 'missing', needsHuman: false, flags: [], subs: [], manual: null, errorTag: null };
}

/**
 * 人工复核入队判定（§7.6）：无人工记录时按判定特征入队。
 * @returns {string[]} reasons 枚举：needs-human | low-confidence | flag | legibility-low | objective-abnormal
 */
export function manualReasons({ judgment = null, objective = null } = {}) {
    const reasons = [];
    if (objective && objective.abnormal === true) reasons.push('objective-abnormal');
    if (judgment) {
        if (judgment.needs_human === true) reasons.push('needs-human');
        if (judgment.confidence !== undefined && judgment.confidence !== null && Number(judgment.confidence) < LOW_CONFIDENCE) reasons.push('low-confidence');
        if (Array.isArray(judgment.flags) && judgment.flags.length > 0) reasons.push('flag');
        if (String(judgment.legibility ?? '').toLowerCase() === 'low') reasons.push('legibility-low');
    }
    return reasons;
}

/** 名次（并列同名次，下一名跳过被占名次）：输入 [{total}]，返回同序的 rank 数组。 */
export function assignRanks(totals) {
    const indexed = totals.map((total, index) => ({ total: Number(total) || 0, index }));
    indexed.sort((a, b) => b.total - a.total || a.index - b.index);
    const ranks = new Array(totals.length).fill(0);
    let lastTotal = null;
    let lastRank = 0;
    indexed.forEach((entry, position) => {
        const rank = lastTotal !== null && entry.total === lastTotal ? lastRank : position + 1;
        ranks[entry.index] = rank;
        lastTotal = entry.total;
        lastRank = rank;
    });
    return ranks;
}

/**
 * 题目统计（§7.6 / F5）：均分、得分率、难度、区分度、高频错因。
 *
 * @param {Array<{bankId:string,no:number,type:string,max:number}>} questions
 * @param {Array<{total:number,status:string,items:Array}>} students 已含每题 item（入参为聚合后的学生数组）
 * @returns {Array<object>}
 */
export function aggregateQuestionStats(questions, students) {
    const present = (Array.isArray(students) ? students : []).filter((student) => student && student.status !== 'absent');
    const n = present.length;
    const ranked = [...present].sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
    return (Array.isArray(questions) ? questions : []).map((question) => {
        const max = Number(question.max) || 0;
        const scores = present.map((student) => {
            const item = (student.items ?? []).find((entry) => entry.bankId === question.bankId);
            return { score: item ? Number(item.score) || 0 : 0, item };
        });
        const avg = n > 0 ? scores.reduce((sum, entry) => sum + entry.score, 0) / n : 0;
        const rate = max > 0 ? avg / max : 0;
        let discrimination = null;
        if (n >= 4) {
            const groupSize = Math.max(1, Math.round(n * DISC_GROUP_RATIO));
            const high = ranked.slice(0, groupSize);
            const low = ranked.slice(-groupSize);
            const meanRate = (group) => {
                const sum = group.reduce((acc, student) => {
                    const item = (student.items ?? []).find((entry) => entry.bankId === question.bankId);
                    return acc + (item ? Number(item.score) || 0 : 0);
                }, 0);
                return max > 0 ? (sum / group.length) / max : 0;
            };
            if (high.length > 0 && low.length > 0) {
                discrimination = Math.round((meanRate(high) - meanRate(low)) * 100) / 100;
            }
        }
        const tagCounts = new Map();
        for (const entry of scores) {
            const item = entry.item;
            if (!item || item.source === 'manual') continue;
            const tag = item.errorTag;
            if (tag) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
        }
        const topErrors = [...tagCounts.entries()]
            .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
            .slice(0, 3)
            .map(([tag, count]) => ({ tag, count }));
        return {
            bankId: question.bankId,
            no: question.no,
            type: question.type,
            max,
            avg: Math.round(avg * 100) / 100,
            rate: Math.round(rate * 10000) / 10000,
            difficulty: Math.round(rate * 10000) / 10000,
            discrimination,
            topErrors
        };
    });
}

/** 总分概览：均分、最高/最低、及格率、优秀率（按 present 学生）。 */
export function aggregateOverview(totals, totalScore) {
    const values = (Array.isArray(totals) ? totals : []).map((value) => Number(value) || 0);
    const n = values.length;
    const full = Number(totalScore) || 0;
    const passScore = full * PASS_LINE;
    const excellentScore = full * EXCELLENT_LINE;
    const avg = n > 0 ? values.reduce((sum, value) => sum + value, 0) / n : 0;
    const max = n > 0 ? Math.max(...values) : null;
    const min = n > 0 ? Math.min(...values) : null;
    return {
        avg: Math.round(avg * 100) / 100,
        max,
        min,
        passRate: n > 0 && full > 0 ? Math.round((values.filter((value) => value >= passScore).length / n) * 10000) / 10000 : 0,
        excellentRate: n > 0 && full > 0 ? Math.round((values.filter((value) => value >= excellentScore).length / n) * 10000) / 10000 : 0,
        paperRate: full > 0 ? Math.round((avg / full) * 10000) / 10000 : 0
    };
}
