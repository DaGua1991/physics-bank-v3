/* ============================================================================
 * 考试阅卷页（M6 前端接入） · assets/exam.js
 * ----------------------------------------------------------------------------
 * 依据 docs/EXAM-GRADING-DEV-SPEC-20261225.md（v1.0 定稿）§10 / §11 实现：
 *   §0 常量   §1 API   §2 状态树   §3 列表页   §4 考试壳
 *   §5 六阶段面板      §6 模态      §7 启动与清理
 * 纯 ES module，无构建；所有写请求自动带署名 by（默认 'DaGua'）。
 * ========================================================================== */

import { pickStylePref, savePickStylePref, pickSimpleRowHtml, pickFullCardHtml } from './question-pick-card.js';

/* ========================================================================== *
 * §0 常量
 * ========================================================================== */

const API_V2 = '/physics-bank-v2';
const API_PREFIX = '/physics-bank';
const TYPE_OPTIONS = ['选择题', '填空题', '实验题', '计算题'];
const EXAM_BASE = `${API_V2}/exams`;
const POLL_MS = 1500;
const BY_KEY = 'pb3.exam.by';
const DEFAULT_BY = 'DaGua';

const STAGES = [
  { id: 'setup', label: '组卷与设置' },
  { id: 'artifacts', label: '卷与卡' },
  { id: 'keys', label: '答案锁定' },
  { id: 'scans', label: '上传答题卡' },
  { id: 'grading', label: '判分与复核' },
  { id: 'results', label: '成绩与发布' }
];

const STATUS_META = {
  draft: { label: '待设置', tone: 'neutral' },
  configured: { label: '待生成卷卡', tone: 'info' },
  paperReady: { label: '卷卡就绪', tone: 'neutral' },
  keysLocked: { label: '待上传', tone: 'gold' },
  scanReady: { label: '判分中/待复核', tone: 'gold' },
  grading: { label: '判分中', tone: 'info' },
  graded: { label: '待发布', tone: 'info' },
  published: { label: '已发布', tone: 'ok' },
  archived: { label: '已归档', tone: 'neutral' }
};

const STATUS_ORDER = ['draft', 'configured', 'paperReady', 'keysLocked', 'scanReady', 'grading', 'graded', 'published', 'archived'];

const LIST_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'prep', label: '筹备中', statuses: 'draft,configured' },
  { id: 'paperReady', label: '卷卡就绪', statuses: 'paperReady' },
  { id: 'keysLocked', label: '待上传', statuses: 'keysLocked' },
  { id: 'scanning', label: '判分中', statuses: 'scanReady,grading' },
  { id: 'graded', label: '待发布', statuses: 'graded' },
  { id: 'published', label: '已发布', statuses: 'published' },
  { id: 'archived', label: '已归档', statuses: 'archived' }
];

const ERROR_TEXT = {
  'bad-request': '请求参数不合法',
  'bad-id': 'ID 不合法',
  'bad-title': '考试名称需为 1–60 字',
  'bad-config': '配置不完整或不合法',
  'bad-score': '分值需为 0.5 的倍数（0.5–100）',
  'total-mismatch': '合计分值不一致',
  'missing-by': '缺少署名',
  'confirm-mismatch': '确认文本不匹配',
  'state-conflict': '当前状态不允许该操作',
  'locked-readonly': '答案锁定后仅可修改备注',
  'published-readonly': '成绩已发布，需先重开成绩',
  'archived-readonly': '已归档的考试只读',
  'bank-root-mismatch': '题库已切换，本考试与当前题库不一致，仅可查看/导出',
  'job-active': '有任务正在运行，请等待完成或先取消',
  'not-ready': '还有未完成的事项，暂不能执行',
  'paper-not-found': '尚未绑定试卷或试卷不存在',
  'paper-empty': '试卷没有题目',
  'paper-too-large': '试卷题目超过 100 题',
  'unknown-ids': '存在题库中找不到的题目',
  'no-model-key': '未配置外部模型：去设置添加 provider',
  'no-draft': '该题尚未解析出答案解析',
  'no-solution': '该题尚无 AI 求解结果，请先解析',
  'draft-edited': '当前草稿有未冻结的人工编辑，不能直接重拆',
  'question-missing': '题目源文件 q.tex 不存在',
  'key-frozen': '该题答案已冻结',
  'key-structural': '小问拆分异常，不能冻结（结构性错误不可强制）',
  'key-not-ready': '答案基准校验未通过',
  'keys-unfrozen': '还有题目未冻结答案',
  'key-answer-missing': '部分客观题缺少标准答案行',
  'keys-locked': '答案已锁定，请先解锁再复核',
  'nothing-to-do': '没有需要处理的目标',
  'nothing-to-grade': '没有需要判分的答题卡',
  'no-objective': '本场没有选择题/填空题',
  'no-subjective': '本场没有计算题/实验题',
  'graded-exists': '已有判分结果，请先清除判分结果',
  'scan-limit': '每场最多上传 10 份扫描',
  'scan-runtime-missing': '扫描运行环境未安装',
  'layout-unsupported': '仅支持一题一卡版式',
  'bad-body': '文件内容不合法（需要 PDF）',
  'bad-filename': '文件名不合法',
  'payload-too-large': '文件超过 100MB 上限',
  'bad-roster': '名单格式不合法',
  'roster-unmatched': '存在不在名单内的学号',
  'bad-manual-score': '分数超出范围或不是 0.5 的倍数',
  'export-failed': '导出失败',
  'backup-failed': '备份失败，已中止写入',
  'python-failed': '后台处理失败',
  'editor-not-open': '复核编辑器未打开',
  'editor-proxy-failed': '复核编辑器连接失败',
  'exam-not-found': '考试不存在或已删除',
  'scan-not-found': '扫描不存在',
  'manifest-not-found': '尚未生成扫描清单',
  'artifact-not-found': '产物尚未生成',
  'not-found': '资源不存在',
  'forbidden-on-public': '该操作请在本机 127.0.0.1 完成'
};

const BLOCKER_TEXT = {
  'scans-missing': '尚未上传答题卡',
  'grading-running': '判分任务正在运行',
  'missing-judgments': '仍有答题卡没有判定',
  'manual-pending': '仍有待人工复核的答题卡',
  'unresolved-student': '有答题卡无法识别学号',
  'duplicate-sheet': '同一学生同一题出现多张卡'
};

const REASON_TEXT = {
  'needs-human': '需人工',
  'low-confidence': '低置信',
  'flag': '标记',
  'legibility-low': '字迹不清',
  'objective-abnormal': '客观异常'
};

const SOURCE_TEXT = { manual: '人工', objective: '客观', ai: 'AI', none: '无' };
const VERDICT_TEXT = { correct: '正确', partial: '部分正确', wrong: '错误', blank: '空白', missing: '未交' };
const ACTION_TEXT = { update: '更新', skip: '跳过', error: '错误' };
const REASON_SKIP_TEXT = { 'human-source': '人工来源答案（默认跳过）', 'no-solution': '没有解析结果', 'analysis-missing': '仅补解析（保留人工答案）' };

const MANUAL_FILTERS = [
  { id: 'pending', label: '待复核', reason: 'all' },
  { id: 'needs-human', label: '需人工', reason: 'needs-human' },
  { id: 'low-confidence', label: '低置信', reason: 'low-confidence' },
  { id: 'flag', label: '标记', reason: 'flag' },
  { id: 'objective-abnormal', label: '客观异常', reason: 'objective-abnormal' },
  { id: 'resolved', label: '已复核', reason: 'resolved' }
];

const RESULT_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'absent', label: '缺考' },
  { id: 'manual', label: '人工改判' },
  { id: 'missing', label: '未交题' }
];

const RESULT_VIEWS = [
  { id: 'students', label: '学生成绩表' },
  { id: 'questions', label: '题目分析' },
  { id: 'raw', label: '原始明细' }
];

const SCAN_TABS = [
  { id: 'pages', label: '整页预览' },
  { id: 'cells', label: '答题区' },
  { id: 'students', label: '学生核对' }
];

/* ========================================================================== *
 * §1 API
 * ========================================================================== */

class ExamError extends Error {
  constructor(status, code, message, details) {
    super(message || ERROR_TEXT[code] || '请求失败');
    this.name = 'ExamError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function qs(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

async function request(url, options = {}) {
  const { method = 'GET', body, query, signal, headers = {} } = options;
  const init = { method, signal, headers: { accept: 'application/json', ...headers } };
  if (body !== undefined) {
    if (typeof body === 'string' || body instanceof Blob || body instanceof FormData || body instanceof ArrayBuffer) {
      init.body = body;
    } else {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }
  let res;
  try {
    res = await fetch(url + qs(query), init);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ExamError(0, 'network', '网络连接失败，请检查本机服务是否正在运行');
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.ok === false) {
      const code = data?.code || `http-${res.status}`;
      throw new ExamError(res.status, code, data?.message || data?.error || ERROR_TEXT[code] || `请求失败（${res.status}）`, data?.details);
    }
    return data;
  }
  if (!res.ok) throw new ExamError(res.status, `http-${res.status}`, `请求失败（${res.status}）`);
  return res;
}

const examApi = (path, options) => request(`${EXAM_BASE}${path}`, options);
const v2Api = (path, options) => request(`${API_V2}${path}`, options);

/** 带超时的单次请求：超时抛可读错误，避免界面永久停在加载态。 */
async function requestWithTimeout(url, options = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await request(url, { ...options, signal: ctrl.signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw new ExamError(0, 'timeout', `请求超时（${Math.round(timeoutMs / 1000)} 秒），请稍后重试`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error) {
  if (!error) return '操作失败';
  if (error.code && ERROR_TEXT[error.code] && !error.message) return ERROR_TEXT[error.code];
  return error.message || ERROR_TEXT[error.code] || '操作失败';
}

/* ========================================================================== *
 * §2 状态树与工具
 * ========================================================================== */

function defaultExamState() {
  return {
    paper: null,
    check: null,
    artifacts: null,
    keys: null,
    scans: { list: [], runtime: null, runtimePoll: null, scanId: '', manifest: null, manifestScanId: '', tab: 'pages', pageIdx: 0, zoom: 1, rot: 0, showUpload: true, mappingEdits: {}, absent: new Set(), absentTouched: false, upload: null },
    grade: null,
    results: null,
    queue: { items: [], total: 0, loading: false, filter: 'pending', order: 'question', idx: 0, scoreDraft: '', commentDraft: '', manifests: {} },
    grading: { tab: 'objective', workers: 3, thinking: true, estimate: null },
    resultsUi: { view: 'students', filter: 'all', sort: 'total', rawStudent: '', exportMenu: false, drawer: null },
    setupUi: { source: 'existing', paperQuery: '', scores: {}, types: {}, batchOpen: false, batchOnlyEmpty: false, batchValues: {}, rosterOpen: false, rosterText: '', rosterPreview: null, title: '', examAt: '', durationMin: '', classId: '', note: '', titleError: '' },
    artifactsUi: { items: [], texts: {}, loading: false, error: '', loadedIds: '', showAnswers: false, answerOverrides: new Map(), style: pickStylePref(), seq: 0 },
    activeJobs: {},
    sideQuery: ''
  };
}

const S = {
  view: 'list',
  list: { items: [], total: 0, filter: 'all', q: '', loading: false, error: '', loaded: false },
  examId: '',
  detail: null,
  stage: 'setup',
  paper: null,
  check: null,
  artifacts: null,
  keys: null,
  scans: { list: [], runtime: null, runtimePoll: null, scanId: '', manifest: null, manifestScanId: '', tab: 'pages', pageIdx: 0, zoom: 1, rot: 0, showUpload: true, mappingEdits: {}, absent: new Set(), absentTouched: false, upload: null },
  grade: null,
  results: null,
  queue: { items: [], total: 0, loading: false, filter: 'pending', order: 'question', idx: 0, scoreDraft: '', commentDraft: '', manifests: {} },
  grading: { tab: 'objective', workers: 3, thinking: true, estimate: null },
  resultsUi: { view: 'students', filter: 'all', sort: 'total', rawStudent: '', exportMenu: false, drawer: null },
  setupUi: { source: 'existing', paperQuery: '', scores: {}, types: {}, batchOpen: false, batchOnlyEmpty: false, batchValues: {}, rosterOpen: false, rosterText: '', rosterPreview: null, title: '', examAt: '', durationMin: '', classId: '', note: '', titleError: '' },
  artifactsUi: { items: [], texts: {}, loading: false, error: '', loadedIds: '', showAnswers: false, answerOverrides: new Map(), style: pickStylePref(), seq: 0 },
  activeJobs: {},
  sideQuery: '',
  jobs: {},
  ui: { busy: {}, modal: null, moreOpen: false, by: DEFAULT_BY, lastFocus: null, toastTimer: null },
  _token: 0,
  _abort: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function fmtTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fmtDateTimeLocal(value) {
  if (!value) return '';
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return text.slice(0, 16);
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function pct(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : '—';
}

function readStoredBy() {
  try {
    const raw = localStorage.getItem(BY_KEY);
    if (raw && raw.trim()) return raw.trim().slice(0, 30);
  } catch { /* ignore */ }
  return DEFAULT_BY;
}

function getBy() { return S.ui.by || readStoredBy() || DEFAULT_BY; }

function setBy(value) {
  const text = String(value ?? '').trim().slice(0, 30);
  if (!text) return false;
  S.ui.by = text;
  try { localStorage.setItem(BY_KEY, text); } catch { /* ignore */ }
  return true;
}

function isObjectiveType(type) {
  return type === '选择题' || type === '填空题';
}

function statusMeta(status) {
  return STATUS_META[status] || { label: status || '未知', tone: 'neutral' };
}

function statusBadge(status) {
  const meta = statusMeta(status);
  return `<span class="status-badge status-badge--${meta.tone}">${esc(meta.label)}</span>`;
}

function toast(text, tone = 'info') {
  const wrap = $('#exam-toast-wrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = `exam-toast${tone === 'bad' ? ' is-bad' : tone === 'ok' ? ' is-ok' : ''}`;
  el.setAttribute('role', 'status');
  el.textContent = text;
  wrap.appendChild(el);
  setTimeout(() => { try { el.remove(); } catch { /* ignore */ } }, 3600);
}

function stageIndex(id) { return STAGES.findIndex((item) => item.id === id); }

function stageUnlock(stage) {
  const derived = S.detail?.derived;
  if (!derived) return { ok: false, reason: '正在读取考试状态' };
  const status = derived.status;
  const idx = STATUS_ORDER.indexOf(status);
  const readonly = status === 'published' || status === 'archived';
  const readonlyReason = status === 'archived' ? '已归档，仅可查看成绩' : '成绩已发布，仅可查看成绩';
  if (stage === 'setup') return readonly ? { ok: false, reason: readonlyReason } : { ok: true, reason: '' };
  if (stage === 'artifacts') {
    if (readonly) return { ok: false, reason: readonlyReason };
    return idx >= 1 ? { ok: true, reason: '' } : { ok: false, reason: '请先在「组卷与设置」选择试卷并保存分值' };
  }
  if (stage === 'keys') {
    if (readonly) return { ok: false, reason: readonlyReason };
    return idx >= 2 ? { ok: true, reason: '' } : { ok: false, reason: '请先生成考试卷与答题卡' };
  }
  if (stage === 'scans') {
    if (readonly) return { ok: false, reason: readonlyReason };
    return idx >= 3 ? { ok: true, reason: '' } : { ok: false, reason: derived.gates?.lock?.reason || '请先锁定答案' };
  }
  if (stage === 'grading') {
    if (readonly) return { ok: false, reason: readonlyReason };
    return idx >= 4 ? { ok: true, reason: '' } : { ok: false, reason: '请先上传答题卡并完成检测' };
  }
  if (stage === 'results') {
    return idx >= 6 ? { ok: true, reason: '' } : { ok: false, reason: derived.gates?.results?.reason || '判分与复核尚未完成' };
  }
  return { ok: false, reason: '' };
}

function defaultStage() {
  const derived = S.detail?.derived;
  if (!derived) return 'setup';
  if (derived.status === 'published' || derived.status === 'archived') return 'results';
  for (let i = STAGES.length - 1; i >= 0; i -= 1) {
    if (stageUnlock(STAGES[i].id).ok) return STAGES[i].id;
  }
  return 'setup';
}

function resetExamState(examId, stage) {
  const fresh = defaultExamState();
  S.examId = examId;
  S.detail = null;
  S.stage = STAGES.some((item) => item.id === stage) ? stage : 'setup';
  S.paper = fresh.paper;
  S.check = fresh.check;
  S.artifacts = fresh.artifacts;
  S.keys = fresh.keys;
  S.scans = fresh.scans;
  S.grade = fresh.grade;
  S.results = fresh.results;
  S.queue = fresh.queue;
  S.grading = fresh.grading;
  S.resultsUi = fresh.resultsUi;
  S.setupUi = fresh.setupUi;
  S.artifactsUi = fresh.artifactsUi;
  S.activeJobs = fresh.activeJobs;
  S.sideQuery = fresh.sideQuery;
  S.jobs = {};
  syncExamTrackerTasks();
}

/* ---------- 轮询管理 ---------- */
const polls = new Map();

function stopPoll(key) {
  const entry = polls.get(key);
  if (entry) {
    clearTimeout(entry.timer);
    polls.delete(key);
  }
}

function stopPolls() {
  for (const key of Array.from(polls.keys())) stopPoll(key);
  if (S.scans.runtimePoll) { clearTimeout(S.scans.runtimePoll); S.scans.runtimePoll = null; }
}

function updateJobProgress(jobId, job) {
  const bar = document.querySelector(`[data-job-bar="${jobId}"] > i`);
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, Number(job?.percent ?? job?.progress?.percent) || 0))}%`;
  const text = document.querySelector(`[data-job-text="${jobId}"]`);
  if (text) {
    const percent = Number(job?.percent ?? job?.progress?.percent) || 0;
    const stage = job?.stage || job?.progress?.stage || '处理中';
    text.textContent = `${stage} · ${Math.round(percent)}%`;
  }
}

/** 统一进度跟踪器（assets/job-tracker.js，先于本模块加载）。 */
function examJobTracker() {
  return (typeof window !== 'undefined' && window.PBJobTracker) || null;
}

/** 走统一弹窗的考试任务：keys-solve / grade-objective / grade-ai（卷卡生成 artifact 维持原轮询）。 */
function examTrackedJobMeta(key) {
  if (key === 'keys-solve') return { title: '批量解析答案', kind: '考试 · AI 解析', targetStage: 'keys' };
  if (key === 'grade-objective') return { title: '客观题自动判分', kind: '考试 · 判分', targetStage: 'grading' };
  if (key === 'grade-ai') return { title: 'AI 判分', kind: '考试 · 判分', targetStage: 'grading' };
  return null;
}

function inferExamJobKey(task) {
  const ctx = task?.context || {};
  if (ctx.jobKey) return ctx.jobKey;
  const type = task?.job?.type || '';
  if (type === 'exam-keys') return 'keys-solve';
  if (type === 'exam-grade') return 'grade-objective';
  return '';
}

/** 打开考试页时，把 tracker 里仍在运行的该考试任务回填到页面内状态（按钮/进度条）。 */
function syncExamTrackerTasks() {
  const tracker = examJobTracker();
  if (!tracker) return;
  const active = tracker.tasks.filter((task) => task.source === 'exam' && !task.settled && (task.context?.examId || task.job?.examId) === S.examId);
  for (const task of active) {
    const job = task.job || { id: task.id, status: task.status, percent: task.percent, stage: task.stage };
    S.jobs[task.id] = job;
    const key = inferExamJobKey(task);
    if (key === 'keys-solve') S.activeJobs.keysSolve = task.id;
    else if (key === 'grade-objective') S.activeJobs.gradeObjective = task.id;
    else if (key === 'grade-ai') S.activeJobs.gradeAi = task.id;
  }
}

function startJobPoll(key, jobId, onDone) {
  stopPoll(key);
  const tracker = examJobTracker();
  const meta = examTrackedJobMeta(key);
  if (tracker && meta) {
    const examId = S.examId;
    const examTitle = S.detail?.exam?.title || S.detail?.title || '';
    const title = examTitle ? `${meta.title} · ${examTitle}` : meta.title;
    const finish = (job) => {
      const finalJob = job || { id: jobId, status: 'failed', error: '任务失败' };
      S.jobs[jobId] = finalJob;
      updateJobProgress(jobId, finalJob);
      void (async () => {
        try { await onDone(finalJob); } catch (error) { toast(`刷新失败：${errorMessage(error)}`, 'bad'); }
      })();
    };
    tracker.begin({
      source: 'exam',
      key: `exam-${key}-${jobId}`,
      id: jobId,
      title,
      kind: meta.kind,
      context: { examId, examTitle, jobKey: key, targetStage: meta.targetStage, stage: S.stage },
      status: 'running',
      stage: key === 'keys-solve' ? '解析中' : (key === 'grade-ai' ? 'AI 判分中' : '客观题判分中'),
      indeterminate: true,
      cancelable: true,
      onProgress(job) { S.jobs[jobId] = job; updateJobProgress(jobId, job); },
      onDone(job) { finish(job); },
      onFail(job, task) { finish(job || { id: jobId, status: 'failed', error: task?.error || '任务失败' }); },
      onCancelled(job) { finish(job || { id: jobId, status: 'cancelled' }); }
    });
    return;
  }
  const entry = { timer: null, tries: 0, jobId, onDone, alive: true };
  polls.set(key, entry);
  const tick = async () => {
    if (!entry.alive || polls.get(key) !== entry) return;
    if (document.hidden) { entry.timer = setTimeout(tick, POLL_MS); return; }
    try {
      const data = await request(`${API_V2}/jobs/${encodeURIComponent(jobId)}`);
      const job = data.job;
      entry.tries = 0;
      S.jobs[jobId] = job;
      updateJobProgress(jobId, job);
      if (job && ['done', 'failed', 'cancelled', 'partial'].includes(job.status)) {
        entry.alive = false;
        stopPoll(key);
        try { await onDone(job); } catch (error) { toast(`刷新失败：${errorMessage(error)}`, 'bad'); }
        return;
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      entry.tries += 1;
      const wait = entry.tries >= 3 ? 5000 : entry.tries === 2 ? 3000 : 2000;
      entry.timer = setTimeout(tick, wait);
      return;
    }
    if (entry.alive && polls.get(key) === entry) entry.timer = setTimeout(tick, POLL_MS);
  };
  entry.timer = setTimeout(tick, 250);
}

async function cancelJob(jobId) {
  if (!jobId) return;
  const tracker = examJobTracker();
  const task = tracker?.findByJobId(jobId) || null;
  if (task && !task.settled) {
    await tracker.cancelTask(task);
    if (task.cancelError) toast(`取消失败：${task.cancelError}`, 'bad');
    return;
  }
  try {
    await request(`${API_V2}/jobs/${encodeURIComponent(jobId)}/actions/cancel`, { method: 'POST', body: {} });
    toast('已请求取消任务', 'info');
  } catch (error) {
    toast(`取消失败：${errorMessage(error)}`, 'bad');
  }
}

/* ========================================================================== *
 * 渲染入口
 * ========================================================================== */

let modalRoot = null;
let toastWrap = null;
let viewRoot = null;

function render() {
  if (!viewRoot) return;
  const root = $('#exam-root', viewRoot);
  if (!root) return;
  root.innerHTML = S.view === 'list' ? listHtml() : shellHtml();
  renderModal();
  applyImgTransform();
}

function renderPanelOnly() {
  if (S.view !== 'exam') { render(); return; }
  const panel = $('#exam-stage-panel', viewRoot);
  if (panel) panel.innerHTML = stagePanelHtml();
  const tabs = $('#exam-stages', viewRoot);
  if (tabs) tabs.innerHTML = stagesInnerHtml();
  const hint = $('#exam-stage-hint', viewRoot);
  if (hint) hint.textContent = stageHintText();
  const foot = $('#exam-foot', viewRoot);
  if (foot) foot.outerHTML = footHtml();
  const head = $('#exam-head', viewRoot);
  if (head && S.detail) head.outerHTML = headHtml();
  renderModal();
  applyImgTransform();
}

function renderSideOnly() {
  const side = $('#exam-side-list', viewRoot);
  if (side) side.innerHTML = sideListHtml();
}

/* ========================================================================== *
 * §3 列表页
 * ========================================================================== */

function listFilterStatuses(filterId) {
  const found = LIST_FILTERS.find((item) => item.id === filterId);
  return found?.statuses || '';
}

async function loadList(options = {}) {
  if (S.list.loading && !options.force) return;
  S.list.loading = true;
  S.list.error = '';
  if (S.view === 'list') render();
  try {
    const data = await examApi('', { query: { status: listFilterStatuses(S.list.filter), q: S.list.q.trim() || undefined, limit: 100 } });
    S.list.items = Array.isArray(data.exams) ? data.exams : [];
    S.list.total = Number(data.total) || S.list.items.length;
    S.list.loaded = true;
  } catch (error) {
    S.list.error = errorMessage(error);
  }
  S.list.loading = false;
  if (S.view === 'list') render();
  else renderSideOnly();
}

function listCardHtml(item) {
  const meta = statusMeta(item.status);
  const progressTotal = 6;
  let done = 1;
  if (['configured'].includes(item.status)) done = 1;
  if (item.status === 'paperReady') done = 2;
  if (item.status === 'keysLocked') done = 3;
  if (['scanReady', 'grading'].includes(item.status)) done = 4;
  if (item.status === 'graded') done = 5;
  if (['published', 'archived'].includes(item.status)) done = 6;
  const manualPending = Number(item.progress?.manualPending) || 0;
  return `<button type="button" class="exam-list-card" data-act="open-exam" data-id="${esc(item.id)}">
    <div class="exam-list-card__top">
      <span class="exam-list-card__title" title="${esc(item.title)}">${esc(item.title)}</span>
      <span class="status-badge status-badge--${meta.tone}">${esc(meta.label)}</span>
    </div>
    <div class="exam-list-card__meta">${esc(item.paperName || '尚未选择试卷')}${item.examAt ? ` · ${esc(fmtTime(item.examAt))}` : ''}</div>
    <div class="exam-list-card__foot">
      <span>${Number(item.questionCount) || 0} 题 · ${Number(item.studentCount) || 0} 人</span>
      <span class="exam-progress"><i style="width:${Math.round((done / progressTotal) * 100)}%"></i></span>
      <span class="exam-mono">${done}/6</span>
      ${manualPending > 0 ? `<span class="exam-dot-alert" title="待人工复核">● ${manualPending}</span>` : ''}
    </div>
  </button>`;
}

function listHtml() {
  const items = S.list.items;
  const chips = LIST_FILTERS.map((item) => `<button type="button" class="chip${S.list.filter === item.id ? ' is-on' : ''}" data-act="list-filter" data-filter="${item.id}" aria-pressed="${S.list.filter === item.id}">${esc(item.label)}</button>`).join('');
  let body = '';
  if (S.list.loading && !S.list.loaded) {
    body = `<div class="exam-list" aria-busy="true">${'<div class="skeleton" style="height:96px"></div>'.repeat(3)}</div>`;
  } else if (S.list.error) {
    body = `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">考试列表读取失败：${esc(S.list.error)}</div><button type="button" class="btn btn--secondary btn--sm" data-act="list-refresh">重试</button></div>`;
  } else if (!items.length) {
    const filtered = S.list.filter !== 'all' || S.list.q.trim() !== '';
    body = `<div class="empty"><strong>${filtered ? '没有符合条件的考试' : '还没有考试'}</strong><p>${filtered ? '换个筛选条件或清空搜索关键词。' : '从精品卷开考，或从题库组卷并存为精品卷。'}</p>${filtered ? '<button type="button" class="btn btn--secondary" data-act="list-clear">清空筛选</button>' : '<button type="button" class="btn btn--primary" data-act="new-exam">新建考试</button>'}</div>`;
  } else {
    body = `<div class="exam-list">${items.map(listCardHtml).join('')}</div>`;
  }
  return `<div class="exam-list-page">
    <div class="exam-list-head">
      <div>
        <h1>考试阅卷</h1>
        <div class="exam-hint">从组卷、卷卡、答案锁定、扫描上传到判分发布，一场考试一条线走完。</div>
      </div>
      <button type="button" class="btn btn--primary" data-act="new-exam">新建考试</button>
    </div>
    <div class="exam-list-tools">
      <div class="exam-row" role="group" aria-label="状态筛选">${chips}</div>
      <span class="exam-grow"></span>
      <input class="exam-input" type="search" placeholder="按考试标题搜索" aria-label="搜索考试" data-bind="list.q" value="${esc(S.list.q)}">
    </div>
    ${body}
  </div>`;
}

/* ========================================================================== *
 * §4 考试壳
 * ========================================================================== */

function sideListHtml() {
  const query = S.sideQuery.trim().toLowerCase();
  const items = S.list.items.filter((item) => !query || String(item.title || '').toLowerCase().includes(query));
  if (!items.length) return `<div class="exam-hint" style="padding:6px 2px">${S.list.loading ? '正在读取…' : '没有匹配的考试'}</div>`;
  return items.map((item) => {
    const meta = statusMeta(item.status);
    const total = 6;
    let done = 1;
    if (item.status === 'paperReady') done = 2;
    if (item.status === 'keysLocked') done = 3;
    if (['scanReady', 'grading'].includes(item.status)) done = 4;
    if (item.status === 'graded') done = 5;
    if (['published', 'archived'].includes(item.status)) done = 6;
    const manualPending = Number(item.progress?.manualPending) || 0;
    return `<button type="button" class="exam-side-card${item.id === S.examId ? ' is-on' : ''}" data-act="open-exam" data-id="${esc(item.id)}">
      <span class="exam-side-card__top">
        <span class="exam-side-card__title" title="${esc(item.title)}">${esc(item.title)}</span>
        <span class="status-badge status-badge--${meta.tone}">${esc(meta.label)}</span>
      </span>
      <span class="exam-side-card__meta">${esc(item.paperName || '尚未选择试卷')}${item.examAt ? ` · ${esc(fmtTime(item.examAt))}` : ''}</span>
      <span class="exam-side-card__foot">
        <span>${Number(item.questionCount) || 0} 题</span>
        <span class="exam-progress"><i style="width:${Math.round((done / total) * 100)}%"></i></span>
        <span class="exam-mono">${done}/6</span>
        ${manualPending > 0 ? `<span class="exam-dot-alert">● ${manualPending}</span>` : ''}
      </span>
    </button>`;
  }).join('');
}

function sideHtml() {
  return `<div class="exam-side__head">
      <h2>考试列表</h2>
      <button type="button" class="btn btn--secondary btn--sm" data-act="new-exam">＋ 新建</button>
    </div>
    <input class="exam-input exam-side__search" type="search" placeholder="搜索考试" aria-label="搜索考试" data-bind="sideQuery" value="${esc(S.sideQuery)}">
    <div class="exam-side__list" id="exam-side-list">${sideListHtml()}</div>`;
}

function headHtml() {
  const detail = S.detail;
  const exam = detail.exam;
  const derived = detail.derived;
  const meta = statusMeta(derived.status);
  const paperName = exam.paper?.paperName || '尚未选择试卷';
  const metaBits = [];
  metaBits.push(`<span>${esc(paperName)}</span>`);
  if (exam.config?.examAt) metaBits.push(`<span>时间 <b class="exam-mono">${esc(fmtTime(exam.config.examAt))}</b></span>`);
  if (exam.config?.durationMin) metaBits.push(`<span>时长 <b class="exam-mono">${esc(exam.config.durationMin)}</b> 分钟</span>`);
  if (exam.config?.totalScore) metaBits.push(`<span>满分 <b class="exam-mono">${esc(exam.config.totalScore)}</b></span>`);
  metaBits.push(`<span>${Number(derived.counts?.questions) || 0} 题</span>`);
  if (derived.counts?.sheets) metaBits.push(`<span>${Number(derived.counts.sheets)} 张卡</span>`);
  const warnings = Array.isArray(detail.warnings) ? detail.warnings : [];
  const warnHtml = warnings.includes('bank-root-changed')
    ? `<div class="alert alert--warn" style="margin:10px 14px 0"><span class="alert__icon">!</span><div class="alert__body">题库已切换，本考试与当前题库不一致，仅可查看/导出。</div></div>`
    : '';
  const moreMenu = S.ui.moreOpen ? `<div class="exam-more-menu" role="menu">
      <button type="button" role="menuitem" data-act="change-by">修改署名（当前：${esc(getBy())}）</button>
      <button type="button" role="menuitem" data-act="open-audit">查看操作记录</button>
      <button type="button" role="menuitem" class="is-danger" data-act="delete-exam">删除考试</button>
    </div>` : '';
  return `<div class="exam-head" id="exam-head">
    <div class="exam-grow">
      <div class="exam-head__title">
        <h1>${esc(exam.title)}</h1>
        <span class="status-badge status-badge--${meta.tone}">${esc(meta.label)}</span>
        ${exam.status !== derived.status ? `<span class="exam-hint">（落盘状态 ${esc(exam.status)}）</span>` : ''}
      </div>
      <div class="exam-head__meta">${metaBits.join('')}</div>
    </div>
    <div class="exam-head__actions">
      <button type="button" class="btn btn--ghost btn--sm" data-act="refresh-detail" aria-label="刷新考试状态">刷新</button>
      <button type="button" class="btn btn--ghost btn--sm" data-act="toggle-more" aria-haspopup="menu" aria-expanded="${S.ui.moreOpen}">更多 ▾</button>
      ${moreMenu}
    </div>
  </div>${warnHtml}`;
}

function stagesInnerHtml() {
  const curIdx = stageIndex(S.stage);
  return STAGES.map((stage, idx) => {
    const unlock = stageUnlock(stage.id);
    const selected = stage.id === S.stage;
    let state = 'todo';
    if (!unlock.ok) state = 'locked';
    else if (idx < curIdx) state = 'done';
    else if (selected) state = 'cur';
    const icon = state === 'done'
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.8 8.2l2.2 2.2 4.2-4.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : state === 'locked'
        ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.2" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.6 7V5.4a2.4 2.4 0 014.8 0V7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'
        : '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2.2"/></svg>';
    const color = state === 'done' ? 'var(--sjz)' : state === 'cur' ? 'var(--accent)' : state === 'locked' ? 'var(--ink-3)' : 'var(--text-3)';
    return `<button type="button" class="exam-stage" role="tab" id="exam-stage-tab-${stage.id}" aria-controls="exam-stage-panel" aria-selected="${selected}" ${unlock.ok ? '' : 'disabled aria-disabled="true"'} data-act="switch-stage" data-stage="${stage.id}">
      <span class="exam-stage__dot" style="color:${color}">${icon}</span>${esc(stage.label)}
    </button>`;
  }).join('');
}

function stageHintText() {
  const unlock = stageUnlock(S.stage);
  if (!unlock.ok && unlock.reason) return unlock.reason;
  const next = STAGES[stageIndex(S.stage) + 1];
  if (!next) return '';
  const nextUnlock = stageUnlock(next.id);
  return nextUnlock.ok ? '' : nextUnlock.reason || '';
}

function footHtml() {
  const idx = stageIndex(S.stage);
  const prev = idx > 0 ? STAGES[idx - 1] : null;
  const next = idx < STAGES.length - 1 ? STAGES[idx + 1] : null;
  const busyKey = `foot-${S.stage}`;
  const busy = Boolean(S.ui.busy[busyKey]);
  const prevBtn = prev ? `<button type="button" class="btn btn--ghost" data-act="switch-stage" data-stage="${prev.id}">上一步：${esc(prev.label)}</button>` : '';
  let hint = '';
  let nextBtn = '';
  if (S.stage === 'setup') {
    const noPaper = !S.detail?.exam?.paper;
    const invalid = scoreInvalidCount();
    hint = noPaper ? '先选择已有精品卷，或从题库组卷' : invalid > 0 ? `有 ${invalid} 题分值未填或非法` : '保存后进入「卷与卡」';
    nextBtn = `<button type="button" class="btn btn--primary${busy ? ' is-loading' : ''}" data-act="save-config" data-next="1" ${noPaper || invalid > 0 || busy ? 'disabled' : ''} aria-describedby="exam-foot-hint">保存并继续</button>`;
  } else if (next) {
    const unlock = stageUnlock(next.id);
    hint = unlock.ok ? '' : (unlock.reason || '');
    let label = `下一步：${next.label}`;
    let primary = true;
    if (S.stage === 'keys') {
      const locked = Boolean(S.detail?.exam?.keys?.locked);
      primary = locked;
      label = locked ? '下一步：上传答题卡' : `下一步：${next.label}`;
    }
    nextBtn = `<button type="button" class="btn ${primary ? 'btn--primary' : 'btn--secondary'}" data-act="switch-stage" data-stage="${next.id}" ${unlock.ok ? '' : 'disabled aria-disabled="true"'} aria-describedby="exam-foot-hint" title="${esc(unlock.ok ? '' : unlock.reason)}">${esc(label)}</button>`;
  } else {
    hint = S.detail?.derived?.status === 'published' ? '成绩已发布，可重开或归档' : S.detail?.derived?.status === 'archived' ? '已归档，仅可查看与导出' : '';
  }
  return `<div class="exam-foot" id="exam-foot">
    <div class="exam-foot__hint" id="exam-foot-hint">${esc(hint)}</div>
    <div class="exam-foot__actions">${prevBtn}${nextBtn}</div>
  </div>`;
}

function shellHtml() {
  const detail = S.detail;
  const main = detail
    ? `${headHtml()}
      <div class="exam-tabsbar">
        <div class="exam-stages" id="exam-stages" role="tablist" aria-label="考试流程阶段">${stagesInnerHtml()}</div>
        <div class="exam-stage-hint" id="exam-stage-hint">${esc(stageHintText())}</div>
      </div>
      <div class="exam-stage-panel" id="exam-stage-panel" role="tabpanel" aria-labelledby="exam-stage-tab-${S.stage}">${stagePanelHtml()}</div>
      ${footHtml()}`
    : `<div class="exam-card"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>`;
  return `<div class="exam-shell">
    <aside class="exam-side" aria-label="考试列表">${sideHtml()}</aside>
    <div class="exam-main">${main}</div>
  </div>`;
}

function stagePanelHtml() {
  if (!S.detail) return `<div class="skeleton"></div>`;
  if (S.stage === 'setup') return setupPanelHtml();
  if (S.stage === 'artifacts') return artifactsPanelHtml();
  if (S.stage === 'keys') return keysPanelHtml();
  if (S.stage === 'scans') return scansPanelHtml();
  if (S.stage === 'grading') return gradingPanelHtml();
  if (S.stage === 'results') return resultsPanelHtml();
  return '';
}

/* ========================================================================== *
 * 数据加载
 * ========================================================================== */

function abortInflight() {
  if (S._abort) { try { S._abort.abort(); } catch { /* ignore */ } }
  S._abort = new AbortController();
}

async function loadDetail(options = {}) {
  const data = await examApi(`/${encodeURIComponent(S.examId)}`, { signal: S._abort?.signal });
  S.detail = data;
  if (options.syncForm !== false) syncSetupFromExam();
  return data;
}

function syncSetupFromExam() {
  const exam = S.detail?.exam;
  if (!exam) return;
  S.setupUi.title = exam.title || '';
  S.setupUi.examAt = fmtDateTimeLocal(exam.config?.examAt);
  S.setupUi.durationMin = exam.config?.durationMin ?? '';
  S.setupUi.classId = exam.config?.classId || '';
  S.setupUi.note = exam.config?.note || '';
  S.setupUi.titleError = '';
  S.setupUi.source = exam.paper?.origin === 'compose' ? 'compose' : 'existing';
  S.setupUi.rosterPreview = null;
  S.scans.absent = new Set((exam.roster || []).filter((row) => row.absent === true).map((row) => String(row.studentNo)));
  S.scans.absentTouched = false;
}

async function loadPaper() {
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/paper`, { signal: S._abort?.signal });
    S.paper = data;
    const scores = {};
    const types = {};
    for (const q of data.questions || []) {
      scores[q.bankId] = q.score === null || q.score === undefined ? '' : String(q.score);
      types[q.bankId] = q.type || '';
    }
    S.setupUi.scores = scores;
    S.setupUi.types = types;
  } catch (error) {
    if (error.status === 404) { S.paper = null; S.setupUi.scores = {}; S.setupUi.types = {}; }
    else throw error;
  }
}

async function loadPapersTree() {
  const data = await request(`${API_V2}/papers`, { signal: S._abort?.signal });
  S.papersNodes = Array.isArray(data.paperTree?.nodes) ? data.paperTree.nodes : [];
}

async function loadCheck() {
  S.check = await examApi(`/${encodeURIComponent(S.examId)}/config/check`, { signal: S._abort?.signal });
}

async function loadArtifacts() {
  S.artifacts = await examApi(`/${encodeURIComponent(S.examId)}/artifacts`, { signal: S._abort?.signal });
}

/** 卷卡页右栏：复用精品卷详情的数据源（/physics-bank/items + /item-texts）取当前试卷题面。 */
async function loadArtifactsPaperDetail(force = false) {
  const ids = Array.isArray(S.detail?.exam?.paper?.ids) ? S.detail.exam.paper.ids : [];
  const ui = S.artifactsUi;
  if (!ui) return;
  if (!ids.length) {
    ui.items = [];
    ui.texts = {};
    ui.error = '';
    ui.loadedIds = '';
    ui.loading = false;
    return;
  }
  const key = ids.join(',');
  if (!force && ui.loadedIds === key && !ui.error) return;
  const seq = ++ui.seq;
  ui.loading = true;
  ui.error = '';
  try {
    const query = new URLSearchParams({ ids: ids.join(','), page: '1', pageSize: String(Math.max(ids.length, 50)) });
    const [itemsRes, textsRes] = await Promise.all([
      request(`${API_PREFIX}/items?${query}`),
      request(`${API_PREFIX}/item-texts`, { method: 'POST', body: { ids } })
    ]);
    if (ui.seq !== seq) return;
    const order = new Map(ids.map((value, index) => [value, index]));
    const items = Array.isArray(itemsRes.items) ? itemsRes.items : [];
    items.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    ui.items = items;
    ui.texts = textsRes.texts && typeof textsRes.texts === 'object' ? textsRes.texts : {};
    ui.error = textsRes.ok === true ? '' : (textsRes.message || '题卡原文未取到，部分题目可能只显示片段');
    ui.loadedIds = key;
  } catch (error) {
    if (ui.seq !== seq) return;
    ui.items = [];
    ui.texts = {};
    ui.error = errorMessage(error);
    ui.loadedIds = '';
  } finally {
    if (ui.seq === seq) ui.loading = false;
  }
}

async function loadKeys() {
  S.keys = await examApi(`/${encodeURIComponent(S.examId)}/keys`, { signal: S._abort?.signal });
}

async function loadRuntime() {
  try {
    const data = await v2Api('/judge/scans/runtime');
    S.scans.runtime = data.runtime || null;
  } catch {
    S.scans.runtime = { ready: false, status: 'failed', log: '读取扫描运行环境失败' };
  }
}

async function loadScans() {
  const data = await examApi(`/${encodeURIComponent(S.examId)}/scans`, { signal: S._abort?.signal });
  S.scans.list = Array.isArray(data.scans) ? data.scans : [];
  if (!S.scans.scanId || !S.scans.list.some((scan) => scan.scanId === S.scans.scanId)) {
    const done = S.scans.list.find((scan) => scan.status === 'done');
    S.scans.scanId = done?.scanId || S.scans.list[0]?.scanId || '';
  }
  if (!S.scans.list.length) S.scans.showUpload = true;
}

async function loadManifest(scanId) {
  if (!scanId) { S.scans.manifest = null; S.scans.manifestScanId = ''; return; }
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}/manifest`, { signal: S._abort?.signal });
    S.scans.manifest = data;
    S.scans.manifestScanId = scanId;
    S.scans.pageIdx = Math.min(S.scans.pageIdx, Math.max(0, (data.pages || []).length - 1));
  } catch (error) {
    if (error.status === 404) { S.scans.manifest = null; S.scans.manifestScanId = scanId; }
    else throw error;
  }
}

async function loadGrade() {
  S.grade = await examApi(`/${encodeURIComponent(S.examId)}/grade`, { signal: S._abort?.signal });
}

async function loadResults() {
  S.results = await examApi(`/${encodeURIComponent(S.examId)}/results`, { signal: S._abort?.signal });
}

async function loadEstimate() {
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/grade/estimate`, { query: { mode: 'ai' }, signal: S._abort?.signal });
    S.grading.estimate = data;
  } catch { S.grading.estimate = null; }
}

async function loadQueue() {
  const filter = MANUAL_FILTERS.find((item) => item.id === S.queue.filter) || MANUAL_FILTERS[0];
  S.queue.loading = true;
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/manual/queue`, { query: { reason: filter.reason }, signal: S._abort?.signal });
    S.queue.items = Array.isArray(data.items) ? data.items : [];
    S.queue.total = Number(data.total) || S.queue.items.length;
  } catch (error) {
    if (error?.name !== 'AbortError') toast(`读取人工队列失败：${errorMessage(error)}`, 'bad');
    S.queue.items = [];
  }
  S.queue.loading = false;
  sortQueueItems();
  if (S.queue.idx >= S.queue.items.length) S.queue.idx = Math.max(0, S.queue.items.length - 1);
  syncQueueDrafts();
}

function sortedQueueItems() {
  const items = [...S.queue.items];
  const byNo = (a, b) => (Number(a.no) - Number(b.no)) || String(a.studentNo || '').localeCompare(String(b.studentNo || ''));
  if (S.queue.order === 'student') {
    return items.sort((a, b) => String(a.studentNo || '').localeCompare(String(b.studentNo || '')) || (Number(a.no) - Number(b.no)));
  }
  return items.sort(byNo);
}

function sortQueueItems() { /* 排序在渲染时按 S.queue.order 计算，保持 idx 指向同一项 */ }

function currentQueueItem() {
  return sortedQueueItems()[S.queue.idx] || null;
}

function syncQueueDrafts() {
  const item = currentQueueItem();
  if (!item) { S.queue.scoreDraft = ''; S.queue.commentDraft = ''; return; }
  S.queue.scoreDraft = item.manual?.score !== undefined && item.manual?.score !== null ? String(item.manual.score) : (item.aiScore !== null && item.aiScore !== undefined ? String(item.aiScore) : '');
  S.queue.commentDraft = item.manual?.comment || '';
}

async function ensureStageData(token = S._token) {
  if (!S.detail) return;
  try {
    if (S.stage === 'setup') {
      if (S.detail.exam.paper && !S.paper) await loadPaper();
      if (!S.papersNodes) await loadPapersTree();
      if (!S.list.loaded && !S.list.loading) void loadList();
    } else if (S.stage === 'artifacts') {
      const hasPaper = Boolean(S.detail?.exam?.paper?.ids?.length);
      await Promise.all([loadArtifacts(), loadCheck(), hasPaper ? loadPaper() : Promise.resolve(), loadArtifactsPaperDetail()]);
    } else if (S.stage === 'keys') {
      await loadKeys();
    } else if (S.stage === 'scans') {
      await Promise.all([loadRuntime(), loadScans()]);
      if (S.scans.scanId && S.scans.manifestScanId !== S.scans.scanId) await loadManifest(S.scans.scanId);
    } else if (S.stage === 'grading') {
      await Promise.all([loadGrade(), loadResults()]);
      if (S.grading.tab === 'manual') await loadQueue();
      if (S.grading.tab === 'ai') await loadEstimate();
    } else if (S.stage === 'results') {
      await loadResults();
    }
  } catch (error) {
    if (error?.name !== 'AbortError' && token === S._token) toast(`加载失败：${errorMessage(error)}`, 'bad');
  }
  if (token === S._token) render();
}

async function refreshAll(options = {}) {
  if (!S.examId || S.view !== 'exam') return;
  const token = S._token;
  try {
    await loadDetail({ syncForm: options.syncForm === true });
    if (token !== S._token) return;
    await ensureStageData(token);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    toast(`刷新失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- 路由 ---------- */

function parseExamHash() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts[0] !== 'exams') return null;
  if (parts.length >= 2) {
    let examId = '';
    try { examId = decodeURIComponent(parts[1]); } catch { examId = parts[1]; }
    const stage = parts[2] && STAGES.some((item) => item.id === parts[2]) ? parts[2] : '';
    return { examId, stage };
  }
  return { examId: '', stage: '' };
}

function syncHash() {
  const hash = S.view === 'list' ? '#/exams' : `#/exams/${encodeURIComponent(S.examId)}/${S.stage}`;
  if (window.location.hash !== hash) window.location.hash = hash;
}

async function openExam(examId, stage) {
  stopPolls();
  abortInflight();
  closeModal({ silent: true });
  const token = ++S._token;
  resetExamState(examId, stage);
  S.view = 'exam';
  render();
  try {
    await loadDetail();
    if (token !== S._token) return;
    const unlock = stageUnlock(S.stage);
    if (!unlock.ok) {
      S.stage = defaultStage();
      if (unlock.reason) toast(unlock.reason, 'warn');
    }
    syncHash();
    render();
    await ensureStageData(token);
  } catch (error) {
    if (token !== S._token || error?.name === 'AbortError') return;
    if (error.status === 404) {
      toast('考试不存在或已删除', 'bad');
      window.location.hash = '#/exams';
      S.view = 'list';
      S.examId = '';
      S.detail = null;
      render();
      loadList({ force: true });
    } else {
      toast(`加载考试失败：${errorMessage(error)}`, 'bad');
      S.view = 'list';
      render();
      loadList({ force: true });
    }
  }
}

function handleRoute(route, options = {}) {
  if (!route) return;
  if (!route.examId) {
    if (S.view === 'list' && !options.force) {
      if (!S.list.loaded && !S.list.loading) void loadList();
      return;
    }
    stopPolls();
    abortInflight();
    closeModal({ silent: true });
    S.view = 'list';
    S.examId = '';
    S.detail = null;
    S._token += 1;
    render();
    void loadList({ force: true });
    return;
  }
  if (S.view === 'exam' && S.examId === route.examId) {
    if (!route.stage || route.stage === S.stage) return;
    const unlock = stageUnlock(route.stage);
    if (unlock.ok) {
      S.stage = route.stage;
      render();
      void ensureStageData(S._token);
    } else {
      S.stage = defaultStage();
      syncHash();
      render();
      void ensureStageData(S._token);
      if (unlock.reason) toast(unlock.reason, 'warn');
    }
    return;
  }
  void openExam(route.examId, route.stage);
}

function onLeaveExams() {
  stopPolls();
  abortInflight();
  if (S.ui.modal?.type === 'editor') closeEditorModal();
  closeModal({ silent: true });
}

/* ========================================================================== *
 * §5 六阶段面板
 * ========================================================================== */

/* ---------------------------- ① 组卷与设置 ---------------------------- */

function defaultScoreByType(type) {
  if (type === '选择题') return 4;
  if (type === '填空题') return 4;
  if (type === '实验题') return 8;
  if (type === '计算题') return 12;
  return 4;
}

function parseScoreValue(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return NaN;
  if (!/^\d+(\.\d+)?$/.test(text)) return NaN;
  const value = Number(text);
  if (!Number.isFinite(value)) return NaN;
  if (value < 0.5 || value > 100) return NaN;
  if (Math.abs(value * 2 - Math.round(value * 2)) > 1e-9) return NaN;
  return value;
}

function scoreInvalidCount() {
  const questions = S.paper?.questions || [];
  if (!questions.length) return 0;
  return questions.filter((q) => !Number.isFinite(parseScoreValue(S.setupUi.scores[q.bankId]))).length;
}

function scoreSum() {
  const questions = S.paper?.questions || [];
  let sum = 0;
  for (const q of questions) {
    const value = parseScoreValue(S.setupUi.scores[q.bankId]);
    if (Number.isFinite(value)) sum += value;
  }
  return Math.round(sum * 100) / 100;
}

function scoreTotalHtml() {
  const questions = S.paper?.questions || [];
  const sum = scoreSum();
  const invalid = scoreInvalidCount();
  return `<span>合计 <b class="exam-mono">${sum}</b> 分 · 共 ${questions.length} 题</span>${invalid > 0 ? `<span class="exam-error-text">有 ${invalid} 题分值未填或非法</span>` : ''}`;
}

function typeGroups() {
  const groups = new Map();
  for (const q of S.paper?.questions || []) {
    const type = String(S.setupUi.types[q.bankId] ?? q.type ?? '').trim() || '未分类';
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(q);
  }
  return groups;
}

function batchRowsHtml() {
  const groups = typeGroups();
  return Array.from(groups.entries()).map(([type, list]) => {
    const objective = isObjectiveType(type);
    return `<div class="exam-batch-row" data-batch-group="${esc(type)}">
      <span class="exam-batch-name"><span class="tag ${objective ? 'tag--blue' : 'tag--neutral'}">${objective ? '客观' : '主观'}</span>${esc(type)} <span class="exam-hint">${list.length} 题</span></span>
      <input class="exam-input" type="number" step="0.5" min="0.5" max="100" inputmode="decimal" placeholder="统一分值" data-batch-value="${esc(type)}" value="${esc(S.setupUi.batchValues[type] ?? '')}" aria-label="${esc(type)}统一分值">
      <button type="button" class="btn btn--secondary btn--sm" data-act="batch-apply" data-type="${esc(type)}">应用到同题型</button>
    </div>`;
  }).join('');
}

function batchPanelHtml() {
  return `<div class="exam-batch" id="exam-batch">
    <div class="exam-row exam-row--between">
      <span class="exam-hint">按当前题型分组；统一分值后应用到同题型全部题目（0.5 步进，0.5–100）。</span>
      <label class="exam-switch"><input type="checkbox" data-check="setup.batchOnlyEmpty" ${S.setupUi.batchOnlyEmpty ? 'checked' : ''}><span>仅填未设置分值的题目</span></label>
    </div>
    <div class="exam-batch-rows" id="exam-batch-rows">${batchRowsHtml()}</div>
  </div>`;
}

function updateTypeRow(bankId) {
  const type = S.setupUi.types[bankId] || '';
  const tag = document.querySelector(`[data-type-tag="${CSS.escape(bankId)}"]`);
  if (tag) {
    const objective = isObjectiveType(type);
    tag.className = `tag ${objective ? 'tag--blue' : 'tag--neutral'}`;
    tag.textContent = objective ? '客观' : '主观';
  }
  const rows = document.querySelector('#exam-batch-rows');
  if (rows && S.setupUi.batchOpen) rows.innerHTML = batchRowsHtml();
}

function folderHasMatch(folder, folders, byParent, matchPaper) {
  const childPapers = byParent.get(folder.id) || [];
  if (childPapers.some(matchPaper)) return true;
  return folders.filter((f) => f.parent === folder.id).some((child) => folderHasMatch(child, folders, byParent, matchPaper));
}

function papersListHtml() {
  const nodes = S.papersNodes || [];
  if (!nodes.length) return `<div class="empty"><strong>还没有精品卷</strong><p>切到「从题库组卷」，选好题目会自动保存为精品卷。</p></div>`;
  const query = S.setupUi.paperQuery.trim().toLowerCase();
  const folders = nodes.filter((node) => node.type === 'folder');
  const papers = nodes.filter((node) => node.type === 'paper');
  const folderName = (id) => folders.find((f) => f.id === id)?.name || '';
  const byParent = new Map();
  for (const paper of papers) {
    const key = paper.parent || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(paper);
  }
  const matchPaper = (paper) => !query || String(paper.name || '').toLowerCase().includes(query) || folderName(paper.parent).toLowerCase().includes(query);
  const selectedId = S.detail?.exam?.paper?.paperId || '';
  const itemHtml = (paper) => `<button type="button" class="exam-paper-item${paper.id === selectedId ? ' is-on' : ''}" data-act="pick-paper" data-paper="${esc(paper.id)}">
      <span class="exam-paper-item__name">${esc(paper.name)}</span>
      <span class="exam-paper-item__n">${(paper.ids || []).length} 题</span>
    </button>`;
  const out = [];
  for (const paper of (byParent.get('') || []).filter(matchPaper)) out.push(itemHtml(paper));
  const renderFolder = (folder, depth) => {
    const childPapers = (byParent.get(folder.id) || []).filter(matchPaper);
    const childFolders = folders.filter((f) => f.parent === folder.id);
    if (query && !folderHasMatch(folder, folders, byParent, matchPaper)) return;
    const open = query ? 'open' : (depth < 1 ? 'open' : '');
    out.push(`<details class="exam-folder" ${open}><summary>${esc(folder.name)} <span class="exam-muted">${childPapers.length} 卷</span></summary><div class="exam-folder__body">`);
    for (const paper of childPapers) out.push(itemHtml(paper));
    for (const child of childFolders) renderFolder(child, depth + 1);
    out.push('</div></details>');
  };
  for (const folder of folders.filter((f) => !f.parent)) renderFolder(folder, 0);
  if (!out.length) return `<div class="empty"><strong>没有匹配的精品卷</strong><p>换个关键词，或切到「从题库组卷」。</p></div>`;
  return out.join('');
}

function setupPanelHtml() {
  const exam = S.detail.exam;
  const paper = exam.paper;
  const questions = S.paper?.questions || [];
  const source = S.setupUi.source;
  const leftBody = source === 'existing'
    ? `<input class="exam-input" type="search" placeholder="按卷名/文件夹名过滤" aria-label="过滤精品卷" data-bind="setup.paperQuery" value="${esc(S.setupUi.paperQuery)}" style="margin-bottom:8px">
       <div class="exam-paper-list" id="exam-paper-list">${papersListHtml()}</div>`
    : `<div class="exam-stack">
        ${paper ? `<div class="exam-selected-paper"><span class="exam-grow exam-ellipsis"><b>${esc(paper.paperName)}</b> · ${questions.length} 题</span><button type="button" class="text-btn" data-act="open-picker">更换选题</button></div>`
          : `<div class="empty"><strong>从题库组卷</strong><p>选题后会自动存为精品卷并绑定到本场考试。</p><button type="button" class="btn btn--secondary" data-act="open-picker">打开选题</button></div>`}
      </div>`;
  const selectedBar = paper
    ? `<hr class="exam-divider"><div class="exam-row exam-row--between">
        <div class="exam-sub exam-grow exam-ellipsis">已绑定：<b>${esc(paper.paperName)}</b> · ${questions.length} 题 · ${paper.origin === 'compose' ? '从题库组卷' : '已有精品卷'}${paper.snapshotAt ? ` · ${esc(fmtTime(paper.snapshotAt))}` : ''}</div>
      </div>`
    : '';

  const scoreRows = questions.map((q) => {
    const value = S.setupUi.scores[q.bankId] ?? '';
    const qtype = S.setupUi.types[q.bankId] ?? q.type ?? '';
    const objective = isObjectiveType(qtype);
    const options = TYPE_OPTIONS.map((t) => `<option value="${esc(t)}"${t === qtype ? ' selected' : ''}>${esc(t)}</option>`).join('');
    const extra = qtype && !TYPE_OPTIONS.includes(qtype) ? `<option value="${esc(qtype)}" selected>${esc(qtype)}（原题型）</option>` : '';
    return `<tr data-score-row="${esc(q.bankId)}">
      <td class="exam-mono">${esc(q.no)}</td>
      <td><span class="exam-type-cell"><select class="exam-select exam-type-select" data-qtype="${esc(q.bankId)}" aria-label="第${esc(q.no)}题题型">${options}${extra}</select><span class="tag ${objective ? 'tag--blue' : 'tag--neutral'}" data-type-tag="${esc(q.bankId)}" title="修正题型只影响本场考试，不改题库">${objective ? '客观' : '主观'}</span></span></td>
      <td class="exam-sub exam-ellipsis" title="${esc(q.source || q.track || '')}">${esc(q.source || q.track || '—')}</td>
      <td><input class="exam-input" type="number" step="0.5" min="0.5" max="100" inputmode="decimal" data-score="${esc(q.bankId)}" value="${esc(value)}" aria-label="第${esc(q.no)}题分值"><div class="exam-error-text" data-score-err="${esc(q.bankId)}"></div></td>
    </tr>`;
  }).join('');
  const scoreCard = questions.length
    ? `${S.setupUi.batchOpen ? batchPanelHtml() : ''}<div class="exam-score-scroll">
        <table class="exam-score-table">
          <thead><tr><th>题号</th><th>题型</th><th>来源</th><th class="is-num">分值</th></tr></thead>
          <tbody>${scoreRows}</tbody>
        </table>
      </div>
      <div class="exam-score-total" id="exam-score-total">${scoreTotalHtml()}</div>
      <div class="exam-row" style="margin-top:8px"><button type="button" class="text-btn" data-act="suggest-scores">按题面/题型填建议分值（仅未设置项）</button></div>`
    : `<div class="empty"><strong>先选择或组卷</strong><p>绑定试卷后在这里逐题设置分值。</p></div>`;

  const roster = Array.isArray(exam.roster) ? exam.roster : [];
  const rosterPreview = S.setupUi.rosterPreview;
  const previewHtml = rosterPreview
    ? `<div style="margin-top:8px">
        ${rosterPreview.errors.length ? `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">${rosterPreview.errors.map(esc).join('<br>')}</div></div>` : ''}
        ${rosterPreview.rows.length ? `<table class="exam-preview-table"><thead><tr><th>学号</th><th>姓名</th><th>座号</th></tr></thead><tbody>${rosterPreview.rows.map((row) => `<tr><td class="exam-mono">${esc(row.studentNo)}</td><td>${esc(row.name || '—')}</td><td>${esc(row.seatNo || '—')}</td></tr>`).join('')}</tbody></table>
        <div class="exam-hint">共 ${rosterPreview.rows.length} 人，确认无误后点「保存名单」。</div>` : ''}
      </div>`
    : '';
  const rosterCard = `<div class="exam-card">
    <button type="button" class="exam-roster-toggle" data-act="toggle-roster" aria-expanded="${S.setupUi.rosterOpen}">
      <span>学生名单（可选，${roster.length} 人）</span><span class="exam-muted">${S.setupUi.rosterOpen ? '收起' : '展开'}</span>
    </button>
    ${S.setupUi.rosterOpen ? `<div class="exam-roster-body">
      ${roster.length ? `<table class="exam-preview-table"><thead><tr><th>学号</th><th>姓名</th><th>座号</th><th>缺考</th></tr></thead><tbody>${roster.map((row) => `<tr><td class="exam-mono">${esc(row.studentNo)}</td><td>${esc(row.name || '—')}</td><td>${esc(row.seatNo || '—')}</td><td>${row.absent ? '<span class="tag tag--red">缺考</span>' : '—'}</td></tr>`).join('')}</tbody></table>
        <div class="exam-row" style="margin-top:8px"><button type="button" class="btn btn--ghost btn--sm" data-act="clear-roster">清空名单</button></div>` : ''}
      <div class="exam-field" style="margin-top:10px">
        <span class="exam-field__label">粘贴名单（每行：学号,姓名,座号；支持英文/中文逗号与 tab）</span>
        <textarea class="exam-textarea" data-bind="setup.rosterText" placeholder="20260301,张三,01">${esc(S.setupUi.rosterText)}</textarea>
      </div>
      <div class="exam-row" style="margin-top:8px">
        <button type="button" class="btn btn--secondary btn--sm" data-act="parse-roster">解析预览</button>
        <label class="btn btn--ghost btn--sm" style="cursor:pointer">选择文件<input type="file" accept=".csv,.txt,text/csv,text/plain" data-act="roster-file" hidden></label>
        <button type="button" class="btn btn--secondary btn--sm" data-act="save-roster" ${rosterPreview?.rows?.length ? '' : 'disabled'}>保存名单</button>
      </div>
      ${previewHtml}
    </div>` : ''}
  </div>`;

  return `<div class="exam-grid-2">
    <div class="exam-stack exam-setup-left">
      <div class="exam-card">
        <div class="exam-block-head">
          <h3>试卷来源</h3>
          <div class="segmented" role="group" aria-label="试卷来源">
            <button type="button" data-act="setup-source" data-source="existing" class="${source === 'existing' ? 'is-active' : ''}" aria-pressed="${source === 'existing'}">选择已有精品卷</button>
            <button type="button" data-act="setup-source" data-source="compose" class="${source === 'compose' ? 'is-active' : ''}" aria-pressed="${source === 'compose'}">从题库组卷</button>
          </div>
        </div>
        ${leftBody}
        ${selectedBar}
      </div>
      ${rosterCard}
    </div>
    <div class="exam-stack exam-setup-right">
      <div class="exam-card">
        <div class="exam-block-head"><h3>基本信息</h3></div>
        <div class="exam-stack" style="gap:10px">
          <label class="exam-field">
            <span class="exam-field__label">考试名称 <em>*</em></span>
            <input class="exam-input" maxlength="60" data-bind="setup.title" value="${esc(S.setupUi.title)}" placeholder="如：高一物理 12 月月考">
            <span class="exam-error-text" id="err-setup-title">${esc(S.setupUi.titleError || '')}</span>
          </label>
          <div class="exam-row" style="align-items:flex-start;gap:10px">
            <label class="exam-field exam-grow"><span class="exam-field__label">考试时间</span><input class="exam-input" type="datetime-local" data-bind="setup.examAt" value="${esc(S.setupUi.examAt)}"></label>
            <label class="exam-field" style="width:112px"><span class="exam-field__label">时长（分钟）</span><input class="exam-input" type="number" min="1" max="600" step="1" data-bind="setup.durationMin" value="${esc(S.setupUi.durationMin)}"></label>
          </div>
          <label class="exam-field"><span class="exam-field__label">班级</span><input class="exam-input" maxlength="40" data-bind="setup.classId" value="${esc(S.setupUi.classId)}"></label>
          <label class="exam-field"><span class="exam-field__label">备注</span><textarea class="exam-textarea" maxlength="500" data-bind="setup.note">${esc(S.setupUi.note)}</textarea></label>
        </div>
      </div>
      <div class="exam-card">
        <div class="exam-block-head">
          <h3>逐题分值</h3>
          ${questions.length ? `<button type="button" class="text-btn" data-act="toggle-batch" aria-expanded="${S.setupUi.batchOpen}">${S.setupUi.batchOpen ? '收起批量设置' : '按题型批量设置'}</button>` : ''}
        </div>
        ${scoreCard}
      </div>
    </div>
  </div>`;
}

/* ---------------------------- ② 卷与卡 ---------------------------- */

function jobBlockHtml(kind, jobId) {
  if (!jobId) return '';
  const job = S.jobs[jobId] || { id: jobId, status: 'running', stage: '排队中', percent: 0 };
  const percent = Math.max(0, Math.min(100, Number(job.percent ?? job.progress?.percent) || 0));
  const stage = job.stage || job.progress?.stage || '处理中';
  const failed = job.status === 'failed';
  return `<div class="exam-stack" style="gap:6px" data-job-block="${esc(kind)}">
    <div class="exam-progress${failed ? ' exam-progress--bad' : ''}" data-job-bar="${esc(jobId)}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
    <div class="exam-row exam-row--between">
      <span class="exam-hint exam-mono" data-job-text="${esc(jobId)}">${esc(stage)} · ${Math.round(percent)}%</span>
      ${failed || job.status === 'cancelled' ? '' : `<button type="button" class="text-btn text-btn--danger" data-act="cancel-job" data-job="${esc(jobId)}">取消生成</button>`}
    </div>
  </div>`;
}

function artifactCardHtml(kind) {
  const exam = S.detail.exam;
  const artifact = kind === 'paper' ? exam.artifacts?.paper : exam.artifacts?.cards;
  const fresh = kind === 'paper' ? S.detail.derived.artifactsFresh?.paper : S.detail.derived.artifactsFresh?.cards;
  const activeJobId = S.activeJobs[kind];
  const activeJob = activeJobId ? S.jobs[activeJobId] : null;
  const items = S.artifacts?.items || [];
  const pdfItem = items.find((item) => item.kind === (kind === 'paper' ? 'paper-pdf' : 'cards-pdf'));
  const texItem = items.find((item) => item.kind === 'paper-tex');
  const readonly = ['published', 'archived'].includes(S.detail.derived.status);
  let stateTag = '<span class="tag tag--neutral">未生成</span>';
  if (activeJobId) stateTag = '<span class="tag tag--purple">生成中</span>';
  else if (artifact) stateTag = fresh ? '<span class="tag tag--blue">可用</span>' : '<span class="tag tag--gold">已过期</span>';
  const title = kind === 'paper' ? '考试卷' : '答题卡';
  const desc = kind === 'paper' ? '模板 guaExam · 题号与分值同考试设置' : '一题一卡版式 · 学生信息由卡面学号格识别';
  const metaBits = [];
  if (artifact) {
    if (kind === 'paper') {
      metaBits.push(`<div>题数 <b class="exam-mono">${Number(S.detail.exam.paper?.ids?.length) || 0}</b></div>`);
      metaBits.push(`<div>生成时间 <b class="exam-mono">${esc(fmtTime(artifact.createdAt))}</b></div>`);
      metaBits.push(`<div>renderHash <span class="exam-mono" title="${esc(artifact.renderHash || '')}">${esc(String(artifact.renderHash || '').slice(0, 8))}</span> · 大小 <span class="exam-mono">${esc(fmtSize(artifact.size))}</span></div>`);
    } else {
      metaBits.push(`<div>卡数 <b class="exam-mono">${Number(artifact.count) || 0}</b> · 页数 <b class="exam-mono">${Number(artifact.pages) || 0}</b>${artifact.answer ? ' · 含答案版' : ''}</div>`);
      metaBits.push(`<div>生成时间 <b class="exam-mono">${esc(fmtTime(artifact.createdAt))}</b></div>`);
      metaBits.push(`<div>renderHash <span class="exam-mono" title="${esc(artifact.renderHash || '')}">${esc(String(artifact.renderHash || '').slice(0, 8))}</span> · 大小 <span class="exam-mono">${esc(fmtSize(artifact.size))}</span></div>`);
    }
  }
  const genLabel = kind === 'paper' ? '生成考试卷' : '生成答题卡';
  const buttons = [];
  if (!readonly) {
    if (!artifact && !activeJobId) {
      buttons.push(`<button type="button" class="btn btn--secondary btn--sm" data-act="gen-artifact" data-kind="${kind}" ${S.ui.busy[`gen-${kind}`] ? 'disabled' : ''}>${genLabel}</button>`);
    } else if (artifact && !activeJobId) {
      if (pdfItem) buttons.push(`<button type="button" class="btn btn--secondary btn--sm" data-act="download" data-url="${esc(pdfItem.url)}" data-name="${esc(pdfItem.name || `${title}.pdf`)}">下载 PDF${kind === 'cards' ? '（合集）' : ''}</button>`);
      if (kind === 'paper' && texItem) buttons.push(`<button type="button" class="btn btn--ghost btn--sm" data-act="download" data-url="${esc(texItem.url)}" data-name="${esc(texItem.name || 'tex.zip')}">下载 TeX 工程</button>`);
      buttons.push(`<button type="button" class="btn btn--ghost btn--sm" data-act="regen-artifact" data-kind="${kind}">重新生成</button>`);
    }
  } else if (pdfItem) {
    buttons.push(`<button type="button" class="btn btn--secondary btn--sm" data-act="download" data-url="${esc(pdfItem.url)}" data-name="${esc(pdfItem.name || `${title}.pdf`)}">下载 PDF</button>`);
  }
  const staleBar = artifact && !fresh && !activeJobId
    ? `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">分值/标题/题序已变化，请重新生成。</div></div>`
    : '';
  const failedJob = activeJobId && activeJob?.status === 'failed'
    ? `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">生成失败：${esc(activeJob.error || '未知错误')}</div>${readonly ? '' : `<button type="button" class="btn btn--secondary btn--sm" data-act="gen-artifact" data-kind="${kind}">重试</button>`}</div>`
    : '';
  return `<div class="exam-card exam-artifact-card">
    <div class="exam-artifact-card__head">
      <h3>${title}${kind === 'cards' ? ' <span class="tag tag--neutral" title="一期版式；整卷卡二期">一题一卡</span>' : ''}</h3>
      ${stateTag}
    </div>
    <div class="exam-hint">${desc}</div>
    ${metaBits.length ? `<div class="exam-artifact-meta">${metaBits.join('')}</div>` : ''}
    ${staleBar}
    ${activeJobId ? jobBlockHtml(kind, activeJobId) : ''}
    ${failedJob}
    <div class="exam-artifact-actions">${buttons.join('')}</div>
  </div>`;
}

function artifactPaperSimpleRowHtml(item, { no, score, texts }) {
  const r = window.__pbQuestionRender;
  const id = esc(item?.id || '');
  const title = esc(r ? r.shortOf(item) : (item?.excerpt || item?.title || item?.id || ''));
  const full = esc(String(item?.excerpt || item?.title || item?.id || '').replace(/\s+/g, ' ').trim());
  const type = String(item?.type || '').trim();
  const hasAns = r ? r.hasAnswer(item, texts) : false;
  return `<div class="pg-simple-item exam-paper-simple-row" data-paper-item="${id}">
    <span class="pg-simple-seq">${esc(no)}</span>
    <span class="pg-simple-main">
      <div class="pg-simple-title" title="${full}">${title}</div>
      <div class="pg-simple-sub">${type ? `<span class="tag tag--type">${esc(type)}</span>` : ''}<span class="pg-simple-answer ${hasAns ? 'is-yes' : 'is-no'}">${hasAns ? '有答案' : '无答案'}</span><span class="pg-simple-id">${id}</span>${Number.isFinite(Number(score)) ? `<span class="pg-simple-id">${esc(score)} 分</span>` : ''}</div>
    </span>
  </div>`;
}

/** 卷卡阶段右栏：当前试卷详情（复用精品卷详情的数据与题卡渲染，只读）。 */
function artifactsPaperDetailHtml() {
  const exam = S.detail.exam;
  const paper = exam.paper;
  const ids = Array.isArray(paper?.ids) ? paper.ids : [];
  const ui = S.artifactsUi || { items: [], texts: {}, loading: false, error: '', showAnswers: false, answerOverrides: new Map(), style: pickStylePref() };
  const keyRows = S.paper?.questions || [];
  const keyMap = new Map(keyRows.map((row) => [row.bankId, row]));
  const total = keyRows.reduce((sum, row) => { const value = Number(row.score); return Number.isFinite(value) ? sum + value : sum; }, 0);
  const style = ui.style === 'simple' ? 'simple' : 'full';
  const styleBtns = [{ id: 'full', label: '完整显示' }, { id: 'simple', label: '简化列表' }].map((entry) => `<button type="button" class="${style === entry.id ? 'is-active' : ''}" data-act="paper-detail-style" data-style="${entry.id}" aria-pressed="${style === entry.id}">${esc(entry.label)}</button>`).join('');
  const tools = `<div class="exam-paper-detail__tools">
      <span class="segmented" role="group" aria-label="试卷详情显示样式">${styleBtns}</span>
      <label class="exam-switch exam-paper-detail__answers"><input type="checkbox" data-check="artifactsUi.showAnswers" ${ui.showAnswers ? 'checked' : ''}><span>显示答案/解析</span></label>
    </div>`;
  const head = `<div class="exam-block-head exam-paper-detail__head">
      <div class="exam-paper-detail__title">
        <h3>当前试卷${paper?.paperName ? ` · ${esc(paper.paperName)}` : ''}</h3>
        <div class="exam-hint">${ids.length} 题 · 合计 ${total} 分${paper?.origin === 'compose' ? ' · 从题库组卷' : ' · 已有精品卷'}${paper?.snapshotAt ? ` · ${esc(fmtTime(paper.snapshotAt))}` : ''}</div>
      </div>
      ${tools}
    </div>`;
  let bodyHtml = '';
  if (!ids.length) {
    bodyHtml = `<div class="empty"><strong>尚未绑定试卷</strong><p>请先在「组卷与设置」选择试卷。</p></div>`;
  } else if (ui.loading && !(ui.items || []).length) {
    bodyHtml = `<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>`;
  } else if (ui.error && !(ui.items || []).length) {
    bodyHtml = `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">试卷详情加载失败：${esc(ui.error)}</div><button type="button" class="text-btn" data-act="paper-detail-retry">重试</button></div>`;
  } else {
    const renderer = window.__pbQuestionRender;
    const itemMap = new Map((ui.items || []).map((item) => [item.id, item]));
    const rows = ids.map((id, index) => {
      const meta = keyMap.get(id) || {};
      const no = meta.no ?? index + 1;
      const score = meta.score ?? (Number.isFinite(Number(keyRows.find((row) => row.bankId === id)?.score)) ? Number(keyRows.find((row) => row.bankId === id).score) : null);
      const item = itemMap.get(id) || {
        id, type: meta.type || '', source: meta.source || '', title: meta.title || '',
        excerpt: meta.title || meta.source || '', answer: '', analysis: '', answerSource: ''
      };
      if (style === 'simple') return artifactPaperSimpleRowHtml(item, { no, score, texts: ui.texts || {} });
      let cardHtml = '';
      if (renderer?.paperCard) cardHtml = renderer.paperCard(item, { texts: ui.texts || {}, showAnswers: ui.showAnswers === true, answerOverrides: ui.answerOverrides });
      if (!cardHtml) cardHtml = `<article class="q-card q-card--readonly" data-id="${esc(id)}"><div class="q-card-main"><div class="q-card-excerpt">${esc(item.excerpt || meta.title || '（题干片段为空）')}</div></div></article>`;
      return `<div class="pg-detail-order-item exam-paper-detail-item" data-paper-item="${esc(id)}">
        <div class="pg-item-head"><div class="pg-detail-seq">${esc(no)}</div><span class="exam-hint exam-mono">${score === null || score === undefined ? '—' : `${esc(score)} 分`}</span></div>
        ${cardHtml}
      </div>`;
    }).join('');
    bodyHtml = `${ui.error ? `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">${esc(ui.error)}</div></div>` : ''}<div class="pg-detail-list exam-paper-detail-list${style === 'simple' ? ' pg-detail-list--simple' : ''}">${rows}</div>`;
  }
  return `<div class="exam-card exam-paper-detail">
    ${head}
    <div class="exam-paper-detail__body">${bodyHtml}</div>
  </div>`;
}

function artifactsPanelHtml() {
  const check = S.check;
  let checkHtml = '';
  if (check) {
    const issues = Array.isArray(check.issues) ? check.issues : [];
    if (!issues.length) {
      checkHtml = `<div class="alert alert--ok"><span class="alert__icon">✓</span><div class="alert__body">配置与产物就绪。</div></div>`;
    } else {
      checkHtml = issues.map((issue) => {
        const tone = issue.level === 'error' ? 'bad' : 'warn';
        const target = (issue.targets || []).includes('paper') || (issue.targets || []).includes('cards') ? 'artifacts' : (issue.targets || []).includes('keys') ? 'keys' : 'setup';
        return `<div class="alert alert--${tone}"><span class="alert__icon">${tone === 'bad' ? '✕' : '!'}</span><div class="alert__body">${esc(issue.message || issue.code)}</div><button type="button" class="text-btn" data-act="switch-stage" data-stage="${target}">去修复</button></div>`;
      }).join('');
    }
  }
  return `<div class="exam-grid-2 exam-artifacts-layout">
    <div class="exam-stack exam-artifacts-rail">
      <div class="exam-artifacts-grid">
        ${artifactCardHtml('paper')}
        ${artifactCardHtml('cards')}
      </div>
      <div class="exam-card exam-check-card">
        <div class="exam-block-head"><h3>自检清单</h3><button type="button" class="text-btn" data-act="refresh-check">重新检查</button></div>
        ${checkHtml || '<div class="exam-hint">正在检查配置与产物…</div>'}
      </div>
    </div>
    ${artifactsPaperDetailHtml()}
  </div>`;
}

/* ---------------------------- ③ 答案锁定 ---------------------------- */

function keyRowStateTag(row) {
  if (row.state === 'frozen') return '<span class="tag tag--blue">已冻结 v' + esc(row.version ?? 1) + '</span>';
  if (row.state === 'draft') return '<span class="tag tag--gold">草稿</span>';
  return '<span class="tag tag--neutral">未解析</span>';
}

function keysPanelHtml() {
  const data = S.keys;
  if (!data) return `<div class="skeleton"></div><div class="skeleton"></div>`;
  const exam = S.detail.exam;
  const locked = Boolean(data.locked || exam.keys?.locked);
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const counts = data.counts || { total: rows.length, unparsed: 0, draft: 0, frozen: 0 };
  const solveJobId = S.activeJobs.keysSolve || data.task?.jobId || null;
  const solveJob = solveJobId ? (S.jobs[solveJobId] || data.task || null) : null;
  const solving = Boolean(solveJob && ['running', 'queued'].includes(solveJob.status || 'running') && (S.activeJobs.keysSolve || data.task?.status === 'running'));
  const allFrozen = counts.total > 0 && counts.frozen === counts.total;
  const freezeBusy = S.ui.busy['freeze-all'];
  const lockBusy = S.ui.busy['lock-open'];
  const modelMissing = S.detail.derived?.modelKey === false || S.ui.modelMissing === true;

  const lockBar = locked
    ? `<div class="alert alert--ok">
        <span class="alert__icon">✓</span>
        <div class="alert__body">答案已锁定 · <b class="exam-mono">${esc(fmtTime(data.lockedAt || exam.keys?.lockedAt))}</b> · ${esc(data.lockedBy || exam.keys?.lockedBy || '—')} · ${counts.total} 题 · v${esc(data.lockVersion || exam.keys?.lockVersion || 1)}</div>
        ${['published', 'archived'].includes(S.detail.derived.status) ? '' : `<button type="button" class="btn btn--danger btn--sm" data-act="unlock-open">申请解锁</button>`}
      </div>`
    : '';

  const keyStatus = S.detail.derived?.status || '';
  const backfillAllowed = ['keysLocked', 'scanReady', 'graded'].includes(keyStatus);
  const backfillHint = backfillAllowed ? '' : `需先完成答案锁定（当前：${statusMeta(keyStatus).label}）`;
  const toolbar = `<div class="exam-toolbar">
      <button type="button" class="btn btn--secondary btn--sm${solving ? ' is-loading' : ''}" data-act="solve-all" ${locked || solving || freezeBusy ? 'disabled' : ''} title="${modelMissing ? '未配置外部模型：去设置添加 provider' : ''}">${solving ? '解析中…' : '批量 AI 解析'}</button>
      ${solving && S.activeJobs.keysSolve ? `<button type="button" class="text-btn text-btn--danger" data-act="cancel-job" data-job="${esc(S.activeJobs.keysSolve)}">取消解析</button>` : ''}
      ${solving ? `<span class="exam-hint exam-mono">已解析 ${esc(solveJob?.done ?? counts.frozen + counts.draft)}/${esc(counts.total)} · 失败 ${esc(solveJob?.failed ?? 0)}</span>` : ''}
      <button type="button" class="btn btn--secondary btn--sm${freezeBusy ? ' is-loading' : ''}" data-act="freeze-all" ${locked || freezeBusy || !counts.draft ? 'disabled' : ''}>${freezeBusy ? `冻结中 ${S.ui.freezeProgress || ''}` : '全部冻结'}</button>
      <button type="button" class="btn btn--secondary btn--sm" data-act="backfill-open" ${backfillAllowed ? '' : 'disabled'} title="${esc(backfillHint)}">回填题库</button>
      <span class="exam-grow"></span>
      ${locked ? '' : `<button type="button" class="btn btn--primary btn--sm${lockBusy ? ' is-loading' : ''}" data-act="lock-open" ${allFrozen && !freezeBusy ? '' : 'disabled'} title="${allFrozen ? '' : `还有 ${counts.total - counts.frozen} 题未冻结`}">锁定本场答案</button>`}
    </div>
    ${locked ? '' : `<div class="exam-hint" style="margin:-4px 0 10px">${allFrozen ? `全部 ${counts.total} 题已冻结，可锁定本场答案。` : `还有 ${counts.total - counts.frozen} 题未冻结${counts.draft ? `（草稿 ${counts.draft} 题可冻结）` : ''}${counts.unparsed ? `（未解析 ${counts.unparsed} 题）` : ''}。`}</div>`}
    ${modelMissing && !locked ? `<div class="alert alert--warn" style="margin-bottom:10px"><span class="alert__icon">!</span><div class="alert__body">未配置外部模型：去设置添加 provider 后才能批量解析。</div><button type="button" class="text-btn" data-act="goto-settings">去设置</button></div>` : ''}`;

  const tableRows = rows.map((row) => {
    const parseTag = row.state === 'frozen'
      ? '<span class="tag tag--blue">已解析</span>'
      : row.state === 'draft' ? '<span class="tag tag--blue">已解析</span>'
        : '<span class="tag tag--neutral">未解析</span>';
    const baseTag = row.frozen
      ? `<span class="tag tag--blue" title="sha256 ${esc(String(row.sha256 || '').slice(0, 8))}">已冻结 v${esc(row.version ?? 1)}</span>`
      : row.state === 'draft' ? '<span class="tag tag--gold">草稿</span>' : '<span class="tag tag--neutral">未冻结</span>';
    const humanSuffix = row.answerSource === 'human' ? (row.analysisMissing ? ' · 人工·缺解析' : ' · 人工') : '';
    const backfillTag = row.answerApplied
      ? `<span class="tag tag--blue">已回填${humanSuffix}</span>`
      : `<span class="tag tag--neutral">未回填${humanSuffix}</span>`;
    const subs = Array.isArray(row.subsMax) && row.subsMax.length
      ? `<span class="exam-hint exam-mono">${row.subsMax.map((s) => `${esc(s.sub)}:${esc(s.max)}`).join(' / ')}</span>`
      : '<span class="exam-muted">—</span>';
    const actions = locked
      ? '<span class="exam-hint">已锁定</span>'
      : [
        row.state === 'unparsed' ? `<button type="button" class="btn btn--ghost btn--sm" data-act="solve-one" data-bank="${esc(row.bankId)}">解析</button>` : '',
        row.state === 'draft' ? `<button type="button" class="btn btn--ghost btn--sm" data-act="editor-open" data-bank="${esc(row.bankId)}">复核</button>` : '',
        row.state === 'frozen' ? `<button type="button" class="btn btn--ghost btn--sm" data-act="editor-open" data-bank="${esc(row.bankId)}">复核</button>` : '',
        row.state === 'draft' ? `<button type="button" class="btn btn--ghost btn--sm" data-act="resplit" data-bank="${esc(row.bankId)}" title="按已有 solution.json 重新拆行（备份当前草稿，不改求解文件）">重拆</button>` : '',
        row.state === 'draft' ? `<button type="button" class="btn btn--secondary btn--sm" data-act="freeze-row" data-bank="${esc(row.bankId)}">冻结</button>` : ''
      ].filter(Boolean).join('');
    return `<tr data-key-row="${esc(row.bankId)}">
      <td class="exam-mono">${esc(row.no)}</td>
      <td>${esc(row.type || '—')}</td>
      <td class="exam-mono">${esc(row.score ?? '—')}</td>
      <td>${subs}</td>
      <td>${parseTag}</td>
      <td>${baseTag}</td>
      <td>${backfillTag}</td>
      <td><div class="exam-row-actions">${actions || '<span class="exam-muted">—</span>'}</div></td>
    </tr>`;
  }).join('');

  return `<div class="exam-stack exam-keys-panel">
    ${lockBar}
    ${toolbar}
    <div class="exam-table-scroll">
      <table class="exam-table exam-key-table">
        <thead><tr><th>题号</th><th>题型</th><th class="is-num">分值</th><th>小问拆分</th><th>AI 解析</th><th>复核基准</th><th>回填状态</th><th>操作</th></tr></thead>
        <tbody>${tableRows || `<tr><td colspan="8"><div class="empty"><strong>本场没有题目</strong></div></td></tr>`}</tbody>
      </table>
    </div>
    <div class="exam-hint">锁定后答案基准不可修改；「回填题库」会把 AI 答案解析写入 q.tex 与 meta.yml（先自动备份；人工来源已有解析默认跳过，仅有答案缺解析时只补解析并改标 AI）。</div>
  </div>`;
}

/* ---------------------------- ④ 上传答题卡 ---------------------------- */

function scanStatusTag(status) {
  if (status === 'done') return '<span class="tag tag--blue">完成</span>';
  if (status === 'running') return '<span class="tag tag--purple">检测中</span>';
  if (status === 'failed') return '<span class="tag tag--red">失败</span>';
  if (status === 'cancelled') return '<span class="tag tag--neutral">已取消</span>';
  return `<span class="tag tag--neutral">${esc(status || '—')}</span>`;
}

function currentScan() {
  return S.scans.list.find((scan) => scan.scanId === S.scans.scanId) || null;
}

function scanImageUrl(scanId, kind, name) {
  return `${EXAM_BASE}/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}/files/${kind}/${encodeURIComponent(name)}`;
}

function scanSourceUrl(scanId) {
  return `${EXAM_BASE}/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}/source.pdf`;
}

function groupIdOfIdx(idx) {
  const n = Number(idx);
  return Number.isFinite(n) ? `g${String(n).padStart(2, '0')}` : '';
}

function cellImgMap(manifest) {
  const map = new Map();
  if (!manifest) return map;
  const byCard = new Map();
  for (const page of manifest.pages || []) {
    if (page.cardIdx !== null && page.cardIdx !== undefined && page.cellImg) byCard.set(Number(page.cardIdx), page.cellImg);
  }
  for (const card of manifest.cards || []) {
    const idx = Number(card.idx);
    map.set(groupIdOfIdx(idx), byCard.get(idx) || '');
  }
  return map;
}

function runtimeSectionHtml() {
  const runtime = S.scans.runtime;
  if (!runtime) return `<div class="exam-hint">正在检查扫描运行环境…</div>`;
  if (runtime.ready) return `<div class="exam-hint">扫描环境已就绪${runtime.python ? ` · <span class="exam-mono">${esc(runtime.python)}</span>` : ''}</div>`;
  const running = runtime.status === 'running';
  const tail = String(runtime.log || '').split('\n').filter(Boolean).slice(-4).join('\n');
  return `<div class="alert alert--warn">
    <span class="alert__icon">!</span>
    <div class="alert__body">扫描运行环境未安装${running ? '（正在准备…）' : ''}${tail ? `<pre class="exam-mono" style="margin:6px 0 0;white-space:pre-wrap;font-size:11px">${esc(tail)}</pre>` : ''}</div>
    ${running ? '' : `<button type="button" class="btn btn--secondary btn--sm" data-act="runtime-install">准备扫描环境</button>`}
  </div>`;
}

function scanUploadHtml() {
  const derived = S.detail.derived;
  const status = derived.status;
  const upload = S.scans.upload;
  const readonly = status === 'published' || status === 'archived';
  if (readonly) return `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">${status === 'archived' ? '已归档，不可再上传答题卡。' : '成绩已发布，仅可查看；如需重传请先重开成绩。'}</div></div>`;
  if (status === 'graded' || (status === 'scanReady' && derived.gates?.scans?.ok === false)) {
    return `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">本场已有判分结果，重新上传需先清除判分结果。</div><button type="button" class="btn btn--danger btn--sm" data-act="clear-grading-open">清除判分结果</button></div>`;
  }
  const gate = derived.gates?.scans;
  const runtimeOk = S.scans.runtime?.ready === true;
  const disabled = !(gate?.ok && runtimeOk) || Boolean(S.activeJobs.scanUpload);
  const uploadActive = upload && upload.status === 'uploading';
  const drop = `<div class="exam-drop${disabled || uploadActive ? ' is-disabled' : ''}" data-act="upload-click" role="button" tabindex="${disabled || uploadActive ? '-1' : '0'}" aria-disabled="${disabled || uploadActive}" aria-label="上传答题卡 PDF">
      <strong>拖入或点击选择答题卡 PDF</strong>
      <span>一题一卡版式 · 不超过 100MB</span>
      <input type="file" accept="application/pdf,.pdf" data-act="upload-file" hidden>
    </div>`;
  const uploadProgress = upload
    ? `<div class="exam-stack" style="gap:5px;margin-top:8px">
        <div class="exam-progress" data-upload-bar><i style="width:${Math.round((upload.sent / Math.max(1, upload.total)) * 100)}%"></i></div>
        <div class="exam-row exam-row--between"><span class="exam-hint">${upload.status === 'uploading' ? `正在上传 ${esc(upload.filename)} · ${esc(fmtSize(upload.sent))} / ${esc(fmtSize(upload.total))}` : upload.status === 'failed' ? `上传失败：${esc(upload.error || '')}` : `已上传 ${esc(upload.filename)}`}</span></div>
      </div>`
    : '';
  const reason = !runtimeOk ? '扫描环境未就绪' : (!gate?.ok ? (gate?.reason || '当前状态不可上传答题卡') : '');
  return `<div class="exam-card">
    <div class="exam-block-head"><h3>上传答题卡</h3><span class="exam-hint">同一考试不同班级/批次可分多份上传</span></div>
    ${drop}
    ${uploadProgress}
    ${reason ? `<div class="exam-hint" style="margin-top:6px">${esc(reason)}</div>` : ''}
  </div>`;
}

function scanProgressHtml() {
  const scan = currentScan();
  if (!scan) return '';
  if (scan.status !== 'running' && !(S.scans.upload?.status === 'uploading')) return '';
  if (scan.status !== 'running') return '';
  const started = scan.uploadedAt ? Date.parse(scan.uploadedAt) : Date.now();
  const elapsed = Math.max(0, Math.round((Date.now() - started) / 1000));
  const tail = String(scan.logTail || '').split('\n').filter(Boolean).slice(-5).join('\n');
  return `<div class="exam-card">
    <div class="exam-block-head"><h3>检测进度 · ${esc(scan.filename || scan.scanId)}</h3><span class="exam-hint exam-mono">已用 ${elapsed}s</span></div>
    <div class="exam-progress"><i style="width:45%"></i></div>
    <div class="exam-row exam-row--between" style="margin-top:8px">
      <span class="exam-hint">${esc(scan.stage || '检测版面')}</span>
      <button type="button" class="text-btn text-btn--danger" data-act="scan-cancel" data-scan="${esc(scan.scanId)}">取消检测</button>
    </div>
    ${tail ? `<pre class="exam-mono" style="margin:8px 0 0;max-height:110px;overflow:auto;font-size:11px;white-space:pre-wrap;color:var(--text-3)">${esc(tail)}</pre>` : ''}
  </div>`;
}

function scansListHtml() {
  const scans = S.scans.list;
  if (!scans.length) return `<div class="empty"><strong>还没有上传答题卡</strong><p>拖入或点击上方区域选择 PDF，上传后会自动检测版面与切分答题区。</p></div>`;
  const readonly = ['graded', 'published', 'archived'].includes(S.detail.derived.status);
  const rows = scans.map((scan) => {
    const active = scan.scanId === S.scans.scanId;
    const roster = scan.roster || {};
    const canDelete = !readonly && scan.status !== 'running' && !(scan.graded?.judged > 0);
    return `<tr class="${active ? 'is-on' : ''}">
      <td><span class="exam-mono">${esc(scan.scanId)}</span></td>
      <td class="exam-ellipsis" style="max-width:200px" title="${esc(scan.filename || '')}">${esc(scan.filename || '—')}</td>
      <td>${scanStatusTag(scan.status)}</td>
      <td class="is-num">${Number(scan.pages) || 0}</td>
      <td class="is-num">${Number(scan.cards) || 0}</td>
      <td class="is-num">${Number(scan.students) || 0}</td>
      <td class="is-num">${Number(scan.warnings) || 0}</td>
      <td class="exam-mono">${esc(fmtTime(scan.uploadedAt))}</td>
      <td><div class="exam-row-actions">
        ${scan.status === 'done' ? `<button type="button" class="btn btn--ghost btn--sm" data-act="scan-select" data-scan="${esc(scan.scanId)}">查看</button>` : ''}
        ${canDelete ? `<button type="button" class="btn btn--ghost btn--sm" data-act="delete-scan-open" data-scan="${esc(scan.scanId)}">删除</button>` : ''}
        ${scan.status === 'failed' || scan.status === 'cancelled' ? `<span class="exam-hint" title="${esc(scan.error || '')}">${esc(String(scan.error || '').slice(0, 24))}</span>` : ''}
      </div></td>
    </tr>`;
  }).join('');
  return `<div class="exam-table-scroll"><table class="exam-table">
    <thead><tr><th>扫描 ID</th><th>文件名</th><th>状态</th><th class="is-num">页</th><th class="is-num">卡</th><th class="is-num">人数</th><th class="is-num">警告</th><th>上传时间</th><th>操作</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function scanPagesHtml(manifest, scanId) {
  const pages = manifest.pages || [];
  if (!pages.length) return `<div class="empty"><strong>没有页面</strong><p>该扫描没有生成页面清单。</p></div>`;
  const idx = Math.min(S.scans.pageIdx, pages.length - 1);
  const page = pages[idx];
  const pageName = `${page.page}.png`;
  const thumbs = pages.map((p, i) => `<button type="button" class="exam-thumb${i === idx ? ' is-on' : ''}" data-act="page-select" data-idx="${i}">
      <span>第 ${i + 1} 页 · ${esc(p.kind || '?')}${p.no ? ` ${esc(p.no)}` : ''}</span>
      ${(!p.ok || (p.reasons || []).length) ? `<span class="exam-thumb__warn" title="${esc((p.reasons || []).join(' / ') || '异常页')}"></span>` : ''}
    </button>`).join('');
  return `<div class="exam-scan-viewer">
    <div class="exam-thumbs">${thumbs}</div>
    <div>
      <div class="exam-img-tools">
        <button type="button" class="icon-btn" data-act="page-prev" aria-label="上一页" ${idx <= 0 ? 'disabled' : ''}>‹</button>
        <span class="exam-hint exam-mono">第 ${idx + 1} / ${pages.length} 页</span>
        <button type="button" class="icon-btn" data-act="page-next" aria-label="下一页" ${idx >= pages.length - 1 ? 'disabled' : ''}>›</button>
        <button type="button" class="icon-btn" data-act="zoom-in" aria-label="放大">＋</button>
        <button type="button" class="icon-btn" data-act="zoom-out" aria-label="缩小">－</button>
        <button type="button" class="icon-btn" data-act="zoom-fit" aria-label="适应窗口">⤢</button>
        <button type="button" class="icon-btn" data-act="rotate" aria-label="旋转 90 度">⟳</button>
        <a class="btn btn--ghost btn--sm" href="${scanSourceUrl(scanId)}" target="_blank" rel="noopener">打开原 PDF</a>
        ${(!page.ok || (page.reasons || []).length) ? `<span class="tag tag--red">${esc((page.reasons || []).join(' / ') || '异常页')}</span>` : ''}
      </div>
      <div class="exam-img-stage">
        <img src="${scanImageUrl(scanId, 'pages', pageName)}" alt="第 ${idx + 1} 页" data-img-main data-act="img-open" data-kind="pages" data-name="${esc(pageName)}" data-caption="第 ${idx + 1} 页" onerror="this.dataset.failed='1';this.alt='整页图不可用，可打开原 PDF 查看'">
      </div>
    </div>
  </div>`;
}

function scanCellsHtml(manifest, scanId) {
  const pages = (manifest.pages || []).filter((p) => p.cellImg);
  if (!pages.length) return `<div class="empty"><strong>没有答题区小图</strong><p>可切到「整页预览」查看原页。</p></div>`;
  const groups = new Map();
  for (const page of pages) {
    const key = `${page.no ?? '?'}`;
    if (!groups.has(key)) groups.set(key, { no: page.no, bankId: page.bankId, items: [] });
    groups.get(key).items.push(page);
  }
  const all = pages.map((p) => ({ src: scanImageUrl(scanId, 'cells', String(p.cellImg).split('/').pop()), caption: `第 ${p.no ?? '?'} 题 · 卡 ${p.cardIdx ?? '?'}` }));
  let counter = 0;
  const groupsHtml = Array.from(groups.values()).sort((a, b) => Number(a.no) - Number(b.no)).map((group) => {
    const cards = group.items.map((page) => {
      const name = String(page.cellImg).split('/').pop();
      const globalIdx = counter++;
      return `<button type="button" class="exam-cell-card" data-act="cell-open" data-idx="${globalIdx}">
        <img src="${scanImageUrl(scanId, 'cells', name)}" alt="第 ${esc(group.no)} 题答题区" loading="lazy">
        <span class="exam-cell-card__meta"><span>第 ${esc(group.no)} 题</span><span>卡 ${esc(page.cardIdx ?? '—')}</span></span>
      </button>`;
    }).join('');
    return `<div class="exam-cell-group">
      <div class="exam-cell-group__head"><span class="exam-mono">第 ${esc(group.no)} 题</span><span class="exam-hint exam-mono">${esc(group.bankId || '')}</span><span class="exam-hint">${group.items.length} 张</span></div>
      <div class="exam-cell-grid">${cards}</div>
    </div>`;
  }).join('');
  S.scans.cellViewer = all;
  return `<div class="exam-cells">${groupsHtml}</div>`;
}

function scanStudentsHtml(manifest, scan, exam) {
  const roster = Array.isArray(exam.roster) ? exam.roster : [];
  const rosterMap = new Map(roster.map((row) => [String(row.studentNo), row]));
  const cards = manifest.cards || [];
  const pageByCard = new Map();
  for (const page of manifest.pages || []) if (page.cardIdx !== null && page.cardIdx !== undefined) pageByCard.set(Number(page.cardIdx), page);
  const rosterStats = scan.roster || {};
  const absentSet = S.scans.absent;
  const rows = cards.map((card) => {
    const groupId = groupIdOfIdx(card.idx);
    const edited = Object.prototype.hasOwnProperty.call(S.scans.mappingEdits, groupId);
    const value = edited ? (S.scans.mappingEdits[groupId] ?? '') : (card.studentId ? String(card.studentId) : '');
    const rosterRow = rosterMap.get(String(value));
    let statusTag = '<span class="tag tag--neutral">未匹配</span>';
    if (edited && value) statusTag = '<span class="tag tag--blue">人工指定</span>';
    else if (value && roster.length && rosterRow) statusTag = '<span class="tag tag--blue">已匹配</span>';
    else if (value && !roster.length) statusTag = '<span class="tag tag--blue">已匹配</span>';
    else if (!value) statusTag = '<span class="tag tag--gold">未识别</span>';
    else statusTag = '<span class="tag tag--gold">名单外</span>';
    const page = pageByCard.get(Number(card.idx));
    const cellName = page?.cellImg ? String(page.cellImg).split('/').pop() : '';
    const selectHtml = roster.length
      ? `<select class="exam-select" data-act="assign-select" data-group="${esc(groupId)}" aria-label="卡 ${esc(card.idx)} 对应学生">
          <option value="">— 未指定 —</option>
          ${roster.map((row) => `<option value="${esc(row.studentNo)}" ${String(row.studentNo) === String(value) ? 'selected' : ''}>${esc(row.studentNo)} ${esc(row.name || '')}</option>`).join('')}
        </select>`
      : `<input class="exam-input exam-mono" data-act="assign-input" data-group="${esc(groupId)}" value="${esc(value)}" placeholder="学号" aria-label="卡 ${esc(card.idx)} 读出学号">`;
    return `<tr class="${statusTag.includes('未匹配') || statusTag.includes('未识别') || statusTag.includes('名单外') ? 'is-warn' : ''}">
      <td class="exam-mono">${esc(groupId)} <span class="exam-muted">#${esc(card.idx ?? '—')}</span></td>
      <td class="exam-mono">${esc(card.no ?? '—')}</td>
      <td class="exam-mono">${esc(card.studentId || '—')}${card.studentSource ? ` <span class="exam-hint">(${esc(card.studentSource)})</span>` : ''}</td>
      <td>${selectHtml}</td>
      <td>${rosterRow ? `${esc(rosterRow.name || '—')} <span class="exam-hint exam-mono">${esc(rosterRow.studentNo)}</span>` : (value ? esc(value) : '—')}</td>
      <td>${statusTag}</td>
      <td>${cellName ? `<button type="button" class="text-btn" data-act="cell-open-one" data-scan="${esc(scan.scanId)}" data-name="${esc(cellName)}" data-caption="卡 ${esc(card.idx)} · 第 ${esc(card.no ?? '?')} 题">查看</button>` : '<span class="exam-muted">—</span>'}</td>
    </tr>`;
  }).join('');
  const dirty = Object.keys(S.scans.mappingEdits).length > 0 || S.scans.absentTouched;
  const absentList = roster.length
    ? `<div class="exam-card" style="margin-top:10px">
        <div class="exam-block-head"><h3>缺考名单</h3><span class="exam-hint">勾选的学生在成绩表中记为缺考</span></div>
        <div class="exam-row">${roster.map((row) => `<label class="exam-switch"><input type="checkbox" data-act="absent-toggle" data-no="${esc(row.studentNo)}" ${absentSet.has(String(row.studentNo)) ? 'checked' : ''}><span>${esc(row.studentNo)} ${esc(row.name || '')}</span></label>`).join('')}</div>
      </div>`
    : '';
  return `<div class="exam-stack">
    <div class="exam-row exam-row--between">
      <div class="exam-summary-bar" style="margin:0;flex:1 1 auto">
        <span>匹配 <b>${Number(rosterStats.matched) || 0}</b></span>
        <span>人工指定 <b>${Number(rosterStats.assigned) || 0}</b></span>
        <span>未匹配 <b style="color:var(--pku)">${Number(rosterStats.unresolved) || 0}</b></span>
        <span>缺考 <b>${Number(rosterStats.absent) || 0}</b></span>
      </div>
      <button type="button" class="btn btn--primary btn--sm" data-act="students-save" ${dirty ? '' : 'disabled'}>保存核对</button>
    </div>
    ${Number(rosterStats.unresolved) > 0 ? `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">还有 ${Number(rosterStats.unresolved)} 张卡未匹配学生，发布前必须处理（可先判分）。</div></div>` : ''}
    ${!roster.length ? `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">未导入名单：将以读出的学号作为学生标识，可手动填写学号。</div></div>` : ''}
    <div class="exam-table-scroll">
      <table class="exam-table">
        <thead><tr><th>卡片</th><th>题号</th><th>读出学号</th><th>对应学生</th><th>姓名 / 学号</th><th>状态</th><th>答题区</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="7"><div class="empty"><strong>没有卡片</strong></div></td></tr>`}</tbody>
      </table>
    </div>
    ${absentList}
  </div>`;
}

function scansPanelHtml() {
  const derived = S.detail.derived;
  const scan = currentScan();
  const manifest = S.scans.manifest && S.scans.manifestScanId === S.scans.scanId ? S.scans.manifest : null;
  const pending = Number(scan?.roster?.unresolved) || 0;
  const tabs = SCAN_TABS.map((tab) => `<button type="button" data-act="scan-tab" data-tab="${tab.id}" class="${S.scans.tab === tab.id ? 'is-active' : ''}" aria-pressed="${S.scans.tab === tab.id}">${esc(tab.label)}${tab.id === 'students' && pending > 0 ? `（待处理 ${pending}）` : ''}</button>`).join('');
  let content = '';
  if (!scan) {
    content = `<div class="empty"><strong>还没有可预览的扫描</strong><p>上传答题卡并完成检测后，可在这里查看整页、答题区与核对学号。</p></div>`;
  } else if (scan.status !== 'done') {
    content = `<div class="empty"><strong>该扫描尚未完成检测</strong><p>状态：${esc(scan.status)}${scan.error ? ` · ${esc(scan.error)}` : ''}</p></div>`;
  } else if (!manifest) {
    content = `<div class="empty"><strong>尚未生成扫描清单</strong><p>请等待检测完成或重新上传。</p></div>`;
  } else if (S.scans.tab === 'pages') {
    content = scanPagesHtml(manifest, scan.scanId);
  } else if (S.scans.tab === 'cells') {
    content = scanCellsHtml(manifest, scan.scanId);
  } else {
    content = scanStudentsHtml(manifest, scan, S.detail.exam);
  }
  const hasScans = S.scans.list.length > 0;
  const uploadAllowed = derived.gates?.scans?.ok === true && S.detail.derived.status !== 'graded';
  const showUpload = uploadAllowed && (!hasScans || S.scans.showUpload);
  return `<div class="exam-stack">
    <div class="exam-card" style="padding:10px 12px">${runtimeSectionHtml()}</div>
    ${showUpload ? scanUploadHtml() : (hasScans && uploadAllowed ? `<div><button type="button" class="btn btn--secondary btn--sm" data-act="toggle-upload">＋ 上传另一份</button></div>` : '')}
    ${scanProgressHtml()}
    ${hasScans ? `<div class="exam-card">
      <div class="exam-block-head"><h3>已上传扫描（${S.scans.list.length}）</h3><button type="button" class="text-btn" data-act="refresh-scans">刷新</button></div>
      ${scansListHtml()}
    </div>` : ''}
    <div class="exam-card">
      <div class="exam-row exam-row--between" style="margin-bottom:10px">
        <div class="segmented" role="group" aria-label="扫描查看方式">${tabs}</div>
        ${scan && manifest ? `<span class="exam-hint">当前：${esc(scan.filename || scan.scanId)} · ${Number(manifest.total) || 0} 页 · ${(manifest.cards || []).length} 卡</span>` : ''}
      </div>
      ${content}
    </div>
  </div>`;
}

/* ---------------------------- ⑤ 判分与复核 ---------------------------- */

function findStudentItem(studentNoOrKey, bankId) {
  const students = S.results?.students || [];
  const student = students.find((s) => s.studentNo === studentNoOrKey || s.studentKey === studentNoOrKey);
  if (!student) return { student: null, item: null };
  const item = (student.items || []).find((it) => it.bankId === bankId) || null;
  return { student, item };
}

function objectiveQuestions() {
  return (S.results?.questions || []).filter((q) => isObjectiveType(q.type));
}

function subjectiveQuestions() {
  return (S.results?.questions || []).filter((q) => !isObjectiveType(q.type));
}

function gradeSummaryText() {
  const grade = S.grade;
  const derived = S.detail?.derived;
  if (!grade && !derived) return '';
  const judged = Number(derived?.counts?.judged) || 0;
  const expected = Number(derived?.counts?.sheets) || 0;
  const pending = Number(grade?.manual?.pending ?? derived?.counts?.manualPending) || 0;
  const failed = Number(grade?.ai?.failed || 0) + Number(grade?.objective?.failed || 0);
  return `已判分 <b>${judged}/${expected}</b> 份卡 · 待人工复核 <b style="color:var(--pku)">${pending}</b> 份 · 失败 <b>${failed}</b> 份`;
}

function gradingTopHtml() {
  const status = S.detail.derived.status;
  const tab = S.grading.tab;
  const tabs = [
    { id: 'objective', label: '客观题' },
    { id: 'ai', label: '主观题 AI' },
    { id: 'manual', label: '人工阅卷' }
  ].map((item) => `<button type="button" data-act="grade-tab" data-tab="${item.id}" class="${tab === item.id ? 'is-active' : ''}" aria-pressed="${tab === item.id}">${esc(item.label)}</button>`).join('');
  return `<div class="exam-summary-bar">${gradeSummaryText()}</div>
    ${status === 'graded' ? `<div class="alert alert--ok" style="margin-bottom:10px"><span class="alert__icon">✓</span><div class="alert__body">判分与复核完成，可生成成绩表。</div><button type="button" class="text-btn" data-act="switch-stage" data-stage="results">去成绩与发布</button></div>` : ''}
    ${status === 'grading' ? `<div class="alert alert--info" style="margin-bottom:10px"><span class="alert__icon">i</span><div class="exam__body">判分任务运行中，完成后自动刷新。</div></div>` : ''}
    <div class="exam-row exam-row--between">
      <div class="segmented" role="group" aria-label="判分子页">${tabs}</div>
      <span class="exam-hint">子页切换不改变流程阶段</span>
    </div>`;
}

function objectiveCellHtml(student, item) {
  if (!item) return '<span class="exam-muted">—</span>';
  if (item.verdict === 'missing') return '<span class="tag tag--neutral">未交</span>';
  const classes = ['exam-obj-cell'];
  if (item.verdict === 'correct') classes.push('is-correct');
  else if (item.verdict === 'wrong') classes.push('is-wrong');
  else if (item.verdict === 'blank') classes.push('is-blank');
  if ((item.flags || []).includes('objective-abnormal')) classes.push('is-abnormal');
  if (item.source === 'manual' || item.manual) classes.push('is-manual');
  return `<button type="button" class="${classes.join(' ')}" data-act="open-cell" data-student="${esc(student.studentNo || student.studentKey)}" data-bank="${esc(item.bankId)}" title="${esc(VERDICT_TEXT[item.verdict] || item.verdict)}${item.manual ? ' · 人工改判' : ''}">
    <span class="exam-obj-cell__dot"></span>
    <span>${esc(item.score)}/${esc(item.max)}</span>
  </button>`;
}

function objectivePanelHtml() {
  const results = S.results;
  if (!results) return `<div class="skeleton"></div>`;
  const objQs = objectiveQuestions();
  if (!objQs.length) {
    return `<div class="empty"><strong>本场没有选择题/填空题</strong><p>无需客观题判分，可直接去主观题 AI 判分。</p><button type="button" class="btn btn--secondary" data-act="grade-tab" data-tab="ai">去主观题 AI 判分</button></div>`;
  }
  const grade = S.grade || {};
  const obj = grade.objective || {};
  const missing = Number(grade.missing?.objective) || 0;
  const jobId = S.activeJobs.gradeObjective || null;
  const job = jobId ? S.jobs[jobId] : null;
  const running = Boolean(jobId && (!job || ['running', 'queued'].includes(job.status)));
  const status = S.detail.derived.status;
  const presentStudents = (results.students || []).filter((s) => s.status === 'present');
  const totalCells = presentStudents.length * objQs.length;
  const doneCount = presentStudents.reduce((sum, stu) => sum + (stu.items || []).filter((it) => objQs.some((q) => q.bankId === it.bankId) && ['objective', 'manual'].includes(it.source)).length, 0);
  const allScored = totalCells > 0 && doneCount >= totalCells;
  const canRun = status === 'scanReady' && !running && totalCells > 0 && !allScored;
  const abnormalCount = (results.students || []).reduce((sum, stu) => sum + (stu.items || []).filter((it) => (it.flags || []).includes('objective-abnormal')).length, 0);
  const opCard = `<div class="exam-card">
    <div class="exam-row exam-row--between">
      <div>
        <div class="exam-section-title" style="margin-bottom:4px">客观题自动判分</div>
        <div class="exam-hint">选择/填空按转写后的作答在本地与标准答案比对；多选全对才得分。</div>
      </div>
      <div class="exam-row">
        ${abnormalCount > 0 ? `<button type="button" class="btn btn--ghost btn--sm" data-act="goto-manual" data-filter="objective-abnormal">查看异常（${abnormalCount}）</button>` : ''}
        <button type="button" class="btn btn--secondary btn--sm${running ? ' is-loading' : ''}" data-act="run-objective" ${canRun ? '' : 'disabled'}>${running ? '判分中…' : (allScored ? '已完成客观题判分' : '开始客观题判分')}</button>
      </div>
    </div>
    ${running ? `<div style="margin-top:10px">${jobBlockHtml('gradeObjective', jobId)}</div>` : ''}
    ${allScored ? `<div class="alert alert--ok" style="margin-top:10px"><span class="alert__icon">✓</span><div class="alert__body">客观题 ${objQs.length} 题 · ${doneCount}/${totalCells} 格已判分 · 全卷得分率 ${pct(results.overview?.paperRate)} · 空白/异常见下表</div></div>` : ''}
    ${missing === 0 && !allScored && status === 'scanReady' ? `<div class="exam-hint" style="margin-top:8px">已有全部客观题判定，点击「开始客观题判分」执行本地比对。</div>` : ''}
  </div>`;
  const students = (results.students || []).filter((stu) => stu.status === 'present');
  const head = objQs.map((q) => `<th class="is-center">第${esc(q.no)}题<span class="exam-hint exam-mono">(${esc(q.max)})</span></th>`).join('');
  const rows = students.map((stu) => {
    const cells = objQs.map((q) => {
      const item = (stu.items || []).find((it) => it.bankId === q.bankId);
      return `<td class="is-center">${objectiveCellHtml(stu, item)}</td>`;
    }).join('');
    return `<tr>
      <td class="exam-mono">${esc(stu.studentNo || '未识别')}</td>
      <td>${esc(stu.name || '—')}</td>
      <td class="exam-mono">${esc(stu.seatNo || '—')}</td>
      ${cells}
      <td class="is-num"><b>${stu.total ?? '—'}</b></td>
    </tr>`;
  }).join('');
  const table = `<div class="exam-table-scroll"><table class="exam-table">
    <thead><tr><th>学号</th><th>姓名</th><th>座号</th>${head}<th class="is-num">总分</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="${4 + objQs.length}"><div class="empty"><strong>没有学生数据</strong></div></td></tr>`}</tbody>
  </table></div>
  <div class="exam-hint" style="margin-top:8px">已判分 ${doneCount}/${totalCells || 0} 格；点击单元格可查看作答与人工改分。</div>`;
  return `<div class="exam-stack">${opCard}${table}</div>`;
}

function aiPanelHtml() {
  const results = S.results;
  if (!results) return `<div class="skeleton"></div>`;
  const subQs = subjectiveQuestions();
  if (!subQs.length) return `<div class="empty"><strong>本场没有计算题/实验题</strong><p>无需主观题 AI 判分。</p></div>`;
  const grade = S.grade || {};
  const ai = grade.ai || {};
  const missing = Number(grade.missing?.subjective) || 0;
  const status = S.detail.derived.status;
  const jobId = S.activeJobs.gradeAi || null;
  const job = jobId ? S.jobs[jobId] : null;
  const running = Boolean(jobId && (!job || ['running', 'queued'].includes(job.status)));
  const est = S.grading.estimate;
  const modelMissing = S.detail.derived?.modelKey === false;
  const canRun = status === 'scanReady' && missing > 0 && !running && !modelMissing;
  const failures = Array.isArray(grade.failures) ? grade.failures : [];
  const estText = est
    ? `待判 <b>${esc(est.requests)}</b> 份 · 预计 <b>${esc(est.requests)}</b> 次请求 · 约 <b>¥${Number(est.estCostCny || 0).toFixed(2)}</b>（估算${est.basis === 'history' ? ' · 按历史用量' : ' · 默认常量'}）`
    : '正在估算…';
  const workerOptions = [1, 2, 3, 4, 6, 8].map((n) => `<option value="${n}" ${Number(S.grading.workers) === n ? 'selected' : ''}>${n}</option>`).join('');
  const percent = Number(job?.percent ?? job?.progress?.percent) || 0;
  const elapsed = job?.createdAt ? Math.max(0, Math.round((Date.now() - Date.parse(job.createdAt)) / 1000)) : 0;
  return `<div class="exam-stack">
    <div class="exam-card">
      <div class="exam-row exam-row--between">
        <div>
          <div class="exam-section-title" style="margin-bottom:4px">主观题 AI 判分</div>
          <div class="exam-hint">对计算题/实验题逐份评分建议；低置信或需人工的份自动进入人工阅卷。</div>
        </div>
      </div>
      <div class="exam-ai-params" style="margin-top:10px">
        <label class="exam-field" style="flex-direction:row;align-items:center;gap:6px"><span class="exam-field__label">并发</span><select class="exam-select" data-bind="grading.workers" ${running ? 'disabled' : ''}>${workerOptions}</select></label>
        <label class="exam-switch"><input type="checkbox" data-check="grading.thinking" ${S.grading.thinking ? 'checked' : ''} ${running ? 'disabled' : ''}><span>深度思考（更准但更慢/更贵）</span></label>
        <span class="exam-estimate exam-grow">${estText}</span>
        <button type="button" class="btn btn--secondary btn--sm${running ? ' is-loading' : ''}" data-act="run-ai" ${canRun ? '' : 'disabled'}>${running ? 'AI 判分中…' : '开始 AI 判分'}</button>
        ${running && jobId ? `<button type="button" class="text-btn text-btn--danger" data-act="cancel-job" data-job="${esc(jobId)}">取消判分</button>` : ''}
      </div>
      ${modelMissing ? `<div class="alert alert--warn" style="margin-top:10px"><span class="alert__icon">!</span><div class="alert__body">未配置外部模型：去设置添加 provider 后才能开始 AI 判分。</div><button type="button" class="text-btn" data-act="goto-settings">去设置</button></div>` : ''}
      ${running ? `<div class="exam-stack" style="gap:6px;margin-top:10px">
        <div class="exam-progress" data-job-bar="${esc(jobId || '')}"><i style="width:${percent}%"></i></div>
        <div class="exam-row exam-row--between"><span class="exam-hint exam-mono" data-job-text="${esc(jobId || '')}">${esc(job?.stage || '判分中')} · ${Math.round(percent)}%</span><span class="exam-hint exam-mono">已用 ${elapsed}s · 已判 ${esc(ai.done ?? 0)} · 失败 ${esc(ai.failed ?? 0)}</span></div>
      </div>` : ''}
      ${!missing && status !== 'scanReady' ? '' : ''}
    </div>
    ${failures.length ? `<div class="exam-card">
      <div class="exam-block-head"><h3>失败份（${failures.length}）</h3><button type="button" class="btn btn--secondary btn--sm" data-act="run-ai" ${status === 'scanReady' && !running && !modelMissing ? '' : 'disabled'}>重试失败份</button></div>
      <div class="exam-table-scroll"><table class="exam-table"><thead><tr><th>扫描</th><th>卡片</th><th>题目</th><th>错误</th></tr></thead><tbody>
        ${failures.map((row) => `<tr><td class="exam-mono">${esc(row.scanId || '—')}</td><td class="exam-mono">${esc(row.groupId || '—')}</td><td class="exam-mono">${esc(row.bankId || '—')}</td><td>${esc(row.error || '')}</td></tr>`).join('')}
      </tbody></table></div>
    </div>` : ''}
    <div class="exam-card">
      <div class="exam-block-head"><h3>判分进度</h3><button type="button" class="btn btn--ghost btn--sm" data-act="goto-manual" data-filter="pending">去人工阅卷（${Number(grade.manual?.pending) || 0}）</button></div>
      <div class="exam-row" style="gap:16px">
        <span class="exam-sub">已判 <b class="exam-mono">${Number(ai.done) || 0}</b> / ${Number(ai.total) || 0}</span>
        <span class="exam-sub">待人工 <b class="exam-mono" style="color:var(--pku)">${Number(grade.manual?.pending) || 0}</b></span>
        <span class="exam-sub">失败 <b class="exam-mono">${Number(ai.failed) || 0}</b></span>
        <span class="exam-sub">待判 <b class="exam-mono">${missing}</b></span>
      </div>
      ${missing === 0 && (Number(ai.total) || 0) > 0 ? `<div class="alert alert--ok" style="margin-top:10px"><span class="alert__icon">✓</span><div class="alert__body">主观题已全部判分；低置信或需人工的份已进入人工阅卷。</div></div>` : ''}
    </div>
  </div>`;
}

function queueImageInfo(item) {
  if (!item) return { src: '', caption: '' };
  const manifest = S.queue.manifests[item.scanId];
  if (!manifest) return { src: '', caption: '' };
  const map = cellImgMap(manifest);
  const cell = map.get(item.groupId);
  if (!cell) return { src: '', caption: '' };
  return { src: scanImageUrl(item.scanId, 'cells', String(cell).split('/').pop()), caption: `${item.groupId} · 第 ${item.no ?? '?'} 题` };
}

async function ensureQueueImage(item) {
  if (!item || S.queue.manifests[item.scanId]) return;
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(item.scanId)}/manifest`);
    S.queue.manifests[item.scanId] = data;
  } catch { S.queue.manifests[item.scanId] = null; }
}

function manualPanelHtml() {
  const results = S.results;
  if (!results) return `<div class="skeleton"></div>`;
  const filter = S.queue.filter;
  const items = sortedQueueItems();
  const current = currentQueueItem();
  const filterChips = MANUAL_FILTERS.map((f) => `<button type="button" class="chip${filter === f.id ? ' is-on' : ''}" data-act="manual-filter" data-filter="${f.id}" aria-pressed="${filter === f.id}">${esc(f.label)}</button>`).join('');
  const queueList = items.length
    ? items.map((item, idx) => {
      const isOn = idx === S.queue.idx;
      const name = item.name || item.studentNo || item.studentKey || '未识别';
      return `<button type="button" class="exam-queue__item${isOn ? ' is-on' : ''}" data-act="queue-select" data-idx="${idx}">
        <span class="exam-queue__item-top"><span>第 ${esc(item.no)} 题 · ${esc(name)}</span><span class="exam-mono">${item.aiScore ?? '—'}/${item.max ?? '—'}</span></span>
        <span class="exam-queue__item-sub">${(item.reasons || []).map((r) => `<span class="tag ${r === 'needs-human' || r === 'objective-abnormal' ? 'tag--red' : 'tag--gold'}">${esc(REASON_TEXT[r] || r)}</span>`).join('')}${item.confidence !== null && item.confidence !== undefined ? `<span>置信 ${(Number(item.confidence) * 100).toFixed(0)}%</span>` : ''}${item.manual ? `<span class="tag tag--blue">已改判 ${esc(item.manual.score)}</span>` : ''}</span>
      </button>`;
    }).join('')
    : `<div class="exam-manual-empty">${S.queue.loading ? '正在读取队列…' : (filter === 'resolved' ? '还没有已复核记录' : '待复核已清空')}</div>`;

  const imgInfo = queueImageInfo(current);
  const { student, item } = current ? findStudentItem(current.studentNo || current.studentKey, current.bankId) : { student: null, item: null };
  const max = current?.max ?? item?.max ?? 0;
  const manual = item?.manual || current?.manual || null;
  const subs = Array.isArray(item?.subs) ? item.subs : [];
  const aiCard = current
    ? `<div class="exam-ai-card">
        <div class="exam-ai-card__line">
          <span class="tag ${current.verdict === 'correct' ? 'tag--blue' : current.verdict === 'wrong' ? 'tag--red' : 'tag--gold'}">${esc(VERDICT_TEXT[current.verdict] || current.verdict || '—')}</span>
          ${item?.confidence !== null && item?.confidence !== undefined ? `<span class="exam-conf"><span class="exam-hint exam-mono">${(Number(item.confidence) * 100).toFixed(0)}%</span><span class="exam-progress" style="width:56px"><i style="width:${Math.round(Number(item.confidence) * 100)}%"></i></span></span>` : (current.confidence !== null && current.confidence !== undefined ? `<span class="exam-conf"><span class="exam-hint exam-mono">${(Number(current.confidence) * 100).toFixed(0)}%</span><span class="exam-progress" style="width:56px"><i style="width:${Math.round(Number(current.confidence) * 100)}%"></i></span></span>` : '')}
          ${item?.needsHuman || (current.reasons || []).includes('needs-human') ? '<span class="tag tag--red">需人工</span>' : ''}
          ${item?.errorTag ? `<span class="tag tag--gold">${esc(item.errorTag)}</span>` : ''}
        </div>
        <div class="exam-hint">AI 建议分 <b class="exam-mono">${esc(current.aiScore ?? item?.score ?? '—')}</b> / ${esc(max)}${item?.breakAt ? ` · breakAt ${esc(item.breakAt)}` : ''}${item?.legibility ? ` · 字迹 ${esc(item.legibility)}` : ''}</div>
        ${(current.reasons || []).length ? `<div class="exam-ai-card__line">${current.reasons.map((r) => `<span class="tag tag--gold">${esc(REASON_TEXT[r] || r)}</span>`).join('')}</div>` : ''}
      </div>`
    : '';
  const subsTable = subs.length
    ? `<table class="exam-subs-mini"><thead><tr><th>小问</th><th>判定</th><th>作答</th><th class="is-num">得分</th></tr></thead><tbody>
        ${subs.map((s) => `<tr><td class="exam-mono">${esc(s.sub)}</td><td>${esc(VERDICT_TEXT[s.verdict] || s.verdict || '—')}</td><td class="is-ans" title="${esc(s.studentAnswer || '')}">${esc(s.studentAnswer || '—')}</td><td class="is-num exam-mono">${esc(s.score ?? '—')}/${esc(s.max ?? '—')}</td></tr>`).join('')}
      </tbody></table>`
    : '';
  const manualInfo = manual
    ? `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">已由 <b>${esc(manual.by || '—')}</b> 于 <span class="exam-mono">${esc(fmtTime(manual.at))}</span> 人工改判为 <b class="exam-mono">${esc(manual.score)}</b> 分${manual.comment ? ` · ${esc(manual.comment)}` : ''}</div><button type="button" class="text-btn text-btn--danger" data-act="manual-revoke">撤销人工判定</button></div>`
    : '';
  const readonly = ['published', 'archived'].includes(S.detail.derived.status);
  const runningGrade = S.detail.derived.status === 'grading';
  const scoreDisabled = readonly || runningGrade || !current || !item?.scanId;
  const scorePanel = current
    ? `<div class="exam-score-panel">
        <div>
          <div class="exam-section-title" style="margin-bottom:2px">${esc(current.name || current.studentNo || current.studentKey || '未识别')} · 第 ${esc(current.no)} 题</div>
          <div class="exam-hint exam-mono">${esc(current.bankId || '')} · 卡 ${esc(current.groupId || '—')} · 来源 ${esc(SOURCE_TEXT[item?.source || 'none'] || '无')}</div>
        </div>
        ${aiCard}
        ${subsTable}
        ${manualInfo}
        <div class="exam-field">
          <span class="exam-field__label">最终得分（0–${esc(max)}，0.5 步进）</span>
          <div class="exam-score-input-wrap">
            <input class="exam-input" type="number" step="0.5" min="0" max="${esc(max)}" inputmode="decimal" data-bind="queue.scoreDraft" value="${esc(S.queue.scoreDraft)}" aria-label="最终得分" ${scoreDisabled ? 'disabled' : ''}>
            <span class="exam-hint exam-mono">/ ${esc(max)}</span>
            <span class="exam-quick-scores">
              <button type="button" class="btn btn--ghost btn--sm" data-act="manual-quick" data-value="${esc(max)}" ${scoreDisabled ? 'disabled' : ''}>满分</button>
              <button type="button" class="btn btn--ghost btn--sm" data-act="manual-quick" data-value="0" ${scoreDisabled ? 'disabled' : ''}>0</button>
            </span>
          </div>
          <span class="exam-error-text" id="exam-manual-err"></span>
        </div>
        <div class="exam-field">
          <span class="exam-field__label">评语（≤200 字）<span class="exam-count" data-count-for="queue.commentDraft">${String(S.queue.commentDraft || '').length}/200</span></span>
          <textarea class="exam-textarea" maxlength="200" data-bind="queue.commentDraft" placeholder="可选，例如：第二问漏写方向，扣 2 分" ${scoreDisabled ? 'disabled' : ''}>${esc(S.queue.commentDraft)}</textarea>
        </div>
        <div class="exam-row">
          <button type="button" class="btn btn--secondary btn--sm" data-act="manual-save" ${scoreDisabled ? 'disabled' : ''}>保存</button>
          <button type="button" class="btn btn--primary btn--sm" data-act="manual-save-next" ${scoreDisabled ? 'disabled' : ''}>保存并下一份</button>
        </div>
        <div class="exam-hint">${runningGrade ? '判分任务进行中，完成后可复核。' : readonly ? '成绩已发布/归档，仅可查看。' : `快捷键：↑/↓ 或 j/k 切换 · ⌘/Ctrl+Enter 保存并下一份`}</div>
      </div>`
    : `<div class="exam-manual-empty">${items.length ? '' : '当前筛选下没有待处理项'}</div>`;

  const batchItems = items.filter((it) => it.aiScore !== null && it.aiScore !== undefined && !it.manual);
  const batchDisabled = readonly || runningGrade || !batchItems.length;
  return `<div class="exam-stack">
    <div class="exam-row exam-row--between">
      <div class="exam-row">
        <div class="exam-row" role="group" aria-label="人工队列筛选">${filterChips}</div>
        <div class="segmented" role="group" aria-label="队列排序">
          <button type="button" data-act="manual-order" data-order="question" class="${S.queue.order === 'question' ? 'is-active' : ''}" aria-pressed="${S.queue.order === 'question'}">按题</button>
          <button type="button" data-act="manual-order" data-order="student" class="${S.queue.order === 'student' ? 'is-active' : ''}" aria-pressed="${S.queue.order === 'student'}">按学生</button>
        </div>
      </div>
      <div class="exam-row">
        <button type="button" class="btn btn--secondary btn--sm" data-act="manual-batch" ${batchDisabled ? 'disabled' : ''}>批量确认当前 ${batchItems.length} 份</button>
      </div>
    </div>
    <div class="exam-manual-grid">
      <div class="exam-manual-col">
        <div class="exam-manual-col__head"><span>队列（${items.length}）</span><span class="exam-hint">↑↓ / j k</span></div>
        <div class="exam-queue">${queueList}</div>
      </div>
      <div class="exam-manual-col">
        <div class="exam-manual-col__head">
          <span>${current ? `第 ${S.queue.idx + 1} / ${items.length} 项 · 第 ${esc(current.no)} 题` : '原图查看'}</span>
          <span class="exam-row">
            ${current ? `<button type="button" class="icon-btn" data-act="queue-prev" aria-label="上一项">‹</button><button type="button" class="icon-btn" data-act="queue-next" aria-label="下一项">›</button>` : ''}
            ${current ? `<a class="btn btn--ghost btn--sm" href="${scanSourceUrl(current.scanId)}" target="_blank" rel="noopener">打开整页</a>` : ''}
          </span>
        </div>
        <div class="exam-manual-stage" data-img-stage>
          ${imgInfo.src
            ? `<img src="${imgInfo.src}" alt="${esc(imgInfo.caption)}" data-img-main data-act="img-open" data-kind="cells" data-name="${esc(imgInfo.src.split('/').pop())}" data-scan="${esc(current.scanId)}" data-caption="${esc(imgInfo.caption)}">`
            : `<div class="exam-manual-empty">${current ? (item?.scanId ? '答题区图片加载中…' : '该题未提交答题卡，无原图') : '从左侧队列选择一项'}</div>`}
        </div>
      </div>
      <div class="exam-manual-col">
        <div class="exam-manual-col__head"><span>评分</span>${current ? `<span class="exam-hint exam-mono">${esc(VERDICT_TEXT[current.verdict] || '')}</span>` : ''}</div>
        ${scorePanel}
      </div>
    </div>
  </div>`;
}

function gradingPanelHtml() {
  const tab = S.grading.tab;
  let body = '';
  if (tab === 'objective') body = objectivePanelHtml();
  else if (tab === 'ai') body = aiPanelHtml();
  else body = manualPanelHtml();
  return `<div class="exam-stack">${gradingTopHtml()}${body}</div>`;
}

/* ---------------------------- ⑥ 成绩与发布 ---------------------------- */

function statCardsHtml(results) {
  const o = results.overview || {};
  const card = (label, value, sub) => `<div class="exam-stat-card"><div class="exam-stat-card__label">${esc(label)}</div><div class="exam-stat-card__value">${value}</div>${sub ? `<div class="exam-stat-card__sub">${esc(sub)}</div>` : ''}</div>`;
  return `<div class="exam-stats-grid">
    ${card('参考人数', `${Number(o.present) || 0}`, `名单 ${Number(o.studentCount) || 0} · 缺考 ${Number(o.absent) || 0}`)}
    ${card('平均分', `${Number(o.avg) || 0}`, `满分 ${Number(o.totalScore) || 0}`)}
    ${card('最高 / 最低', `${Number(o.max) || 0} / ${Number(o.min) || 0}`, '')}
    ${card('及格率', pct(o.passRate), `≥ ${Number(o.passLine) || 0} 分`)}
    ${card('优秀率', pct(o.excellentRate), `≥ ${Number(o.excellentLine) || 0} 分`)}
    ${card('全卷得分率', pct(o.paperRate), '')}
  </div>`;
}

function sortedStudents(results) {
  const students = [...(results.students || [])];
  const filter = S.resultsUi.filter;
  const filtered = students.filter((stu) => {
    if (filter === 'absent') return stu.status === 'absent';
    if (filter === 'manual') return (stu.items || []).some((it) => it.source === 'manual' || it.manual);
    if (filter === 'missing') return (stu.items || []).some((it) => it.verdict === 'missing');
    return true;
  });
  const sort = S.resultsUi.sort;
  if (sort === 'studentNo') filtered.sort((a, b) => String(a.studentNo || '').localeCompare(String(b.studentNo || '')));
  else if (sort === 'seatNo') filtered.sort((a, b) => String(a.seatNo || '').localeCompare(String(b.seatNo || ''), undefined, { numeric: true }));
  else filtered.sort((a, b) => {
    if (a.status === 'absent' && b.status !== 'absent') return 1;
    if (b.status === 'absent' && a.status !== 'absent') return -1;
    return (Number(b.total) || 0) - (Number(a.total) || 0) || (Number(a.rank) || 0) - (Number(b.rank) || 0);
  });
  return filtered;
}

function studentsTableHtml(results) {
  const questions = results.questions || [];
  const students = sortedStudents(results);
  if (!students.length) return `<div class="empty"><strong>没有符合条件的学生</strong><p>换个筛选条件再试。</p></div>`;
  const headCells = questions.map((q) => `<th class="is-center">第${esc(q.no)}题<span class="exam-hint exam-mono">(${esc(q.max)})</span></th>`).join('');
  const rows = students.map((stu) => {
    const absent = stu.status === 'absent';
    const cells = questions.map((q) => {
      if (absent) return '<td class="is-center exam-muted">—</td>';
      const item = (stu.items || []).find((it) => it.bankId === q.bankId);
      if (!item) return '<td class="is-center exam-muted">—</td>';
      if (item.verdict === 'missing') return `<td class="is-center"><button type="button" class="text-btn" data-act="open-cell" data-student="${esc(stu.studentNo || stu.studentKey)}" data-bank="${esc(q.bankId)}"><span class="tag tag--neutral">未交</span></button></td>`;
      const manual = item.source === 'manual' || item.manual;
      return `<td class="is-center"><button type="button" class="text-btn exam-mono" data-act="open-cell" data-student="${esc(stu.studentNo || stu.studentKey)}" data-bank="${esc(q.bankId)}" title="${esc(VERDICT_TEXT[item.verdict] || '')}${manual ? ' · 人工改判' : ''}">${esc(item.score)}/${esc(item.max)}${manual ? '<span class="exam-flag-dot" title="人工改判"></span>' : ''}</button></td>`;
    }).join('');
    return `<tr class="${absent ? 'is-absent' : ''}">
      <td class="exam-mono">${stu.rank ?? '—'}</td>
      <td class="exam-mono is-sticky-col">${esc(stu.studentNo || '未识别')}</td>
      <td>${esc(stu.name || (stu.studentNo ? '—' : '未识别'))}</td>
      <td class="exam-mono">${esc(stu.seatNo || '—')}</td>
      <td>${absent ? '<span class="tag tag--neutral">缺考</span>' : '<span class="tag tag--blue">参考</span>'}</td>
      ${cells}
      <td class="is-num exam-total-col">${absent ? '—' : esc(stu.total ?? '—')}</td>
    </tr>`;
  }).join('');
  return `<div class="exam-table-scroll"><table class="exam-table">
    <thead><tr><th class="is-center">名次</th><th class="is-sticky-col">学号</th><th>姓名</th><th>座号</th><th>状态</th>${headCells}<th class="is-num">总分</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function questionsTableHtml(results) {
  const stats = results.questionsStats || [];
  if (!stats.length) return `<div class="empty"><strong>没有题目分析数据</strong></div>`;
  const rows = stats.map((q) => `<tr>
    <td class="exam-mono">${esc(q.no)}</td>
    <td>${esc(q.type || '—')}</td>
    <td class="is-num">${esc(q.max)}</td>
    <td class="is-num">${esc(q.avg ?? '—')}</td>
    <td><span class="exam-mono">${pct(q.rate)}</span><span class="exam-mini-bar"><i style="width:${Math.round((Number(q.rate) || 0) * 100)}%"></i></span></td>
    <td class="is-num">${Number.isFinite(Number(q.difficulty)) ? Number(q.difficulty).toFixed(2) : '—'}</td>
    <td class="is-num" title="${q.discrimination === null || q.discrimination === undefined ? '样本不足' : ''}">${q.discrimination === null || q.discrimination === undefined ? '—' : Number(q.discrimination).toFixed(2)}</td>
    <td>${(q.topErrors || []).slice(0, 3).map((e) => `<span class="tag tag--gold">${esc(e.tag)}×${esc(e.count)}</span>`).join(' ') || '—'}</td>
  </tr>`).join('');
  return `<div class="exam-table-scroll"><table class="exam-table">
    <thead><tr><th>题号</th><th>题型</th><th class="is-num">满分</th><th class="is-num">均分</th><th>得分率</th><th class="is-num">难度</th><th class="is-num">区分度</th><th>高频错因</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function rawDetailHtml(results) {
  const students = results.students || [];
  if (!students.length) return `<div class="empty"><strong>没有学生数据</strong></div>`;
  const currentNo = S.resultsUi.rawStudent || students[0].studentNo || students[0].studentKey;
  const student = students.find((s) => (s.studentNo || s.studentKey) === currentNo) || students[0];
  const options = students.map((s) => `<option value="${esc(s.studentNo || s.studentKey)}" ${s === student ? 'selected' : ''}>${esc(s.studentNo || s.studentKey)} ${esc(s.name || '')}</option>`).join('');
  const rows = [];
  for (const item of student.items || []) {
    if (!item.subs || !item.subs.length) {
      rows.push(`<tr><td class="exam-mono">${esc(item.no)}</td><td>—</td><td>${esc(VERDICT_TEXT[item.verdict] || item.verdict || '—')}</td><td class="is-num exam-mono">${esc(item.score)}/${esc(item.max)}</td><td>${esc(SOURCE_TEXT[item.source] || '无')}</td><td>—</td><td>${esc(item.manual?.comment || '—')}</td></tr>`);
      continue;
    }
    for (const sub of item.subs) {
      rows.push(`<tr>
        <td class="exam-mono">${esc(item.no)}</td>
        <td class="exam-mono">${esc(sub.sub)}</td>
        <td>${esc(VERDICT_TEXT[sub.verdict] || sub.verdict || '—')}</td>
        <td class="is-num exam-mono">${esc(sub.score)}/${esc(sub.max)}</td>
        <td>${esc(SOURCE_TEXT[item.source] || '无')}</td>
        <td style="max-width:260px" class="exam-ellipsis" title="${esc(sub.studentAnswer || '')}">${esc(sub.studentAnswer || '—')}</td>
        <td>${esc(item.manual?.comment || sub.errorTag || '—')}</td>
      </tr>`);
    }
  }
  return `<div class="exam-row" style="margin-bottom:8px"><label class="exam-field" style="flex-direction:row;align-items:center;gap:6px"><span class="exam-field__label">学生</span><select class="exam-select" style="width:auto;height:32px" data-bind="resultsUi.rawStudent">${options}</select></label></div>
    <div class="exam-table-scroll"><table class="exam-table">
      <thead><tr><th>题号</th><th>小问</th><th>判定</th><th class="is-num">得分/满分</th><th>来源</th><th>学生作答</th><th>评语</th></tr></thead>
      <tbody>${rows.join('') || `<tr><td colspan="7"><div class="empty"><strong>该学生没有作答记录</strong></div></td></tr>`}</tbody>
    </table></div>`;
}

function publishCardHtml(results) {
  const detail = S.detail;
  const exam = detail.exam;
  const status = detail.derived.status;
  const gates = detail.derived.gates || {};
  const blockers = gates.publish?.blockers || [];
  if (status === 'archived') {
    return `<div class="exam-card exam-publish-card">
      <div class="exam-block-head"><h3>成绩已归档</h3><span class="tag tag--neutral">只读</span></div>
      <div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">已归档 · <span class="exam-mono">${esc(fmtTime(exam.archivedAt))}</span> · ${esc(exam.archivedBy || '—')}。仅可查看与导出；如需修改请新建考试。</div></div>
    </div>`;
  }
  if (status === 'published') {
    const pub = exam.publish || {};
    return `<div class="exam-card exam-publish-card">
      <div class="exam-block-head"><h3>成绩已发布</h3><span class="tag tag--blue">已发布</span></div>
      <div class="alert alert--ok"><span class="alert__icon">✓</span><div class="alert__body">已发布 · <span class="exam-mono">${esc(fmtTime(pub.publishedAt))}</span> · ${esc(pub.publishedBy || '—')} · resultsHash <span class="exam-mono" title="${esc(pub.resultsHash || '')}">${esc(String(pub.resultsHash || '').slice(0, 8))}</span></div></div>
      <div class="exam-row" style="margin-top:10px">
        <button type="button" class="btn btn--danger btn--sm" data-act="reopen-open">重开成绩</button>
        <button type="button" class="btn btn--secondary btn--sm" data-act="archive-open">归档</button>
      </div>
      <div class="exam-hint" style="margin-top:8px">重开需填写原因；重开后已写题库的统计文件保留，下次发布覆盖并先备份。</div>
    </div>`;
  }
  const canPublish = status === 'graded' && gates.publish?.ok === true;
  const blockerHtml = blockers.length
    ? `<div class="exam-publish-blockers">${blockers.map((code) => `<button type="button" data-act="jump-blocker" data-code="${esc(code)}">• ${esc(BLOCKER_TEXT[code] || code)}</button>`).join('')}</div>`
    : '';
  const backfillChecked = S.ui.publishBackfill === true;
  const note = exam.publishHistory?.length ? `<div class="exam-hint">历史发布记录：${exam.publishHistory.length} 次（重开留档）。</div>` : '';
  return `<div class="exam-card exam-publish-card">
    <div class="exam-block-head"><h3>发布成绩</h3><span class="tag ${canPublish ? 'tag--purple' : 'tag--gold'}">${canPublish ? '可发布' : '未就绪'}</span></div>
    <div class="exam-hint">发布后将写入题库统计文件并锁定成绩，重开需填写原因。</div>
    ${blockerHtml}
    ${blockers.length ? '' : `<div class="exam-hint" style="color:var(--sjz)">所有阻塞项已清零，可以发布。</div>`}
    <div class="exam-row" style="margin-top:10px;align-items:flex-end">
      <label class="exam-field" style="width:180px"><span class="exam-field__label">署名</span><input class="exam-input" data-bind="ui.by" value="${esc(getBy())}" maxlength="30"></label>
      <label class="exam-switch" style="margin-bottom:9px"><input type="checkbox" data-check="ui.publishBackfill" ${backfillChecked ? 'checked' : ''}><span>同时回填尚未回填的答案解析（人工已有解析跳过；仅缺解析时只补解析并改标 AI）</span></label>
    </div>
    <div class="exam-row" style="margin-top:10px">
      <button type="button" class="btn btn--primary" data-act="publish-open" ${canPublish ? '' : 'disabled'} title="${esc(canPublish ? '' : (gates.publish?.reason || '还有未完成事项'))}">${backfillChecked ? '发布成绩并回填题库' : '发布成绩'}</button>
      ${!canPublish && gates.publish?.reason ? `<span class="exam-hint">${esc(gates.publish.reason)}</span>` : ''}
    </div>
    ${note}
  </div>`;
}

function resultsPanelHtml() {
  const results = S.results;
  if (!results) return `<div class="skeleton"></div>`;
  const status = S.detail.derived.status;
  const gates = results.gates || S.detail.derived.gates || {};
  const exportOk = gates.export?.ok === true;
  const views = RESULT_VIEWS.map((v) => `<button type="button" data-act="result-view" data-view="${v.id}" class="${S.resultsUi.view === v.id ? 'is-active' : ''}" aria-pressed="${S.resultsUi.view === v.id}">${esc(v.label)}</button>`).join('');
  const filters = RESULT_FILTERS.map((f) => `<button type="button" class="chip${S.resultsUi.filter === f.id ? ' is-on' : ''}" data-act="result-filter" data-filter="${f.id}" aria-pressed="${S.resultsUi.filter === f.id}">${esc(f.label)}</button>`).join('');
  const sortSelect = `<select class="exam-select" data-bind="resultsUi.sort" aria-label="排序方式">
      <option value="total" ${S.resultsUi.sort === 'total' ? 'selected' : ''}>总分从高到低</option>
      <option value="studentNo" ${S.resultsUi.sort === 'studentNo' ? 'selected' : ''}>学号升序</option>
      <option value="seatNo" ${S.resultsUi.sort === 'seatNo' ? 'selected' : ''}>座号升序</option>
    </select>`;
  const exportDisabled = exportOk ? '' : 'disabled';
  const exportMenu = S.resultsUi.exportMenu
    ? `<div class="exam-export-menu__list" role="menu">
        <button type="button" role="menuitem" data-act="export-file" data-format="csv" data-layout="score">学生成绩表 CSV</button>
        <button type="button" role="menuitem" data-act="export-file" data-format="csv" data-layout="question">题目分析 CSV</button>
        <button type="button" role="menuitem" data-act="export-file" data-format="csv" data-layout="raw">原始明细 CSV</button>
      </div>`
    : '';
  let body = '';
  if (S.resultsUi.view === 'students') body = studentsTableHtml(results);
  else if (S.resultsUi.view === 'questions') body = questionsTableHtml(results);
  else body = rawDetailHtml(results);
  const toolbar = `<div class="exam-result-toolbar">
      <div class="exam-row">
        ${S.resultsUi.view === 'students' ? `<div class="exam-row" role="group" aria-label="学生筛选">${filters}</div>${sortSelect}` : ''}
      </div>
      <div class="exam-row">
        <div class="exam-export-menu">
          <button type="button" class="btn btn--secondary btn--sm" data-act="toggle-export-menu" ${exportDisabled} aria-haspopup="menu" aria-expanded="${S.resultsUi.exportMenu}">导出 CSV ▾</button>
          ${exportMenu}
        </div>
        <button type="button" class="btn btn--secondary btn--sm" data-act="export-file" data-format="xlsx" ${exportDisabled}>导出 Excel</button>
        ${!exportOk ? `<span class="exam-hint">${esc(gates.export?.reason || '判分未完成，暂不可导出')}</span>` : ''}
      </div>
    </div>`;
  return `<div class="exam-stack exam-results-panel">
    ${status === 'published' ? `<div class="alert alert--ok"><span class="alert__icon">✓</span><div class="alert__body">成绩已发布，页面为只读；重开成绩后可修改。</div></div>` : ''}
    ${status === 'archived' ? `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">已归档 · <span class="exam-mono">${esc(fmtTime(S.detail.exam.archivedAt))}</span>，仅可查看与导出。</div></div>` : ''}
    ${statCardsHtml(results)}
    <div class="exam-row exam-row--between">
      <div class="segmented" role="group" aria-label="成绩视图">${views}</div>
      <span class="exam-hint">${Number(results.overview?.present) || 0} 人参考 · ${(results.questions || []).length} 题 · 生成于 <span class="exam-mono">${esc(fmtTime(results.generatedAt))}</span></span>
    </div>
    ${toolbar}
    <div class="exam-results-body">${body}</div>
    ${publishCardHtml(results)}
  </div>`;
}

/* ========================================================================== *
 * §6 模态
 * ========================================================================== */

function modalShell(inner, options = {}) {
  const cls = options.cls ? ` ${options.cls}` : '';
  return `<div class="exam-modal${cls}" role="dialog" aria-modal="true" aria-label="${esc(options.title || '对话框')}">
    ${options.noHead ? '' : `<div class="exam-modal__head"><h2>${esc(options.title || '')}</h2><button type="button" class="exam-modal__close" data-act="modal-close" aria-label="关闭">×</button></div>`}
    ${inner}
  </div>`;
}

function modalErrorHtml(m) {
  return m.error ? `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">${esc(m.error)}</div></div>` : '';
}

function confirmModalHtml(m) {
  const body = typeof m.bodyHtml === 'function' ? m.bodyHtml(m) : (m.bodyHtml || '');
  const typedOk = !m.requireText || String(m.typed || '').trim() === m.requireText;
  const byOk = !m.byField || String(m.by ?? '').trim().length > 0;
  const confirmCls = m.danger ? 'btn--danger-solid' : 'btn--primary';
  return modalShell(`
    <div class="exam-modal__body">
      ${body}
      ${m.byField ? `<label class="exam-field"><span class="exam-field__label">署名 <em>*</em></span><input class="exam-input" maxlength="30" data-bind="modal.by" data-autofocus value="${esc(m.by ?? '')}" placeholder="默认 ${DEFAULT_BY}"></label>` : ''}
      ${m.requireText ? `<label class="exam-field"><span class="exam-field__label">请键入 <b class="exam-mono">${esc(m.requireText)}</b> 以确认</span><input class="exam-input" data-bind="modal.typed" data-autofocus value="${esc(m.typed ?? '')}" autocomplete="off"></label>` : ''}
      ${modalErrorHtml(m)}
    </div>
    <div class="exam-modal__foot">
      <button type="button" class="btn btn--ghost" data-act="modal-close" ${m.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="btn ${confirmCls}${m.busy ? ' is-loading' : ''}" data-act="modal-confirm" data-modal-confirm ${(!typedOk || !byOk || m.busy) ? 'disabled' : ''}>${esc(m.confirmLabel || '确认')}</button>
    </div>`, { title: m.title, cls: m.wide ? 'exam-modal--wide' : '' });
}

function modalHtml(m) {
  if (m.type === 'confirm') return confirmModalHtml(m);
  if (m.type === 'new-exam') {
    const len = String(m.title || '').length;
    return modalShell(`
      <div class="exam-modal__body">
        <label class="exam-field">
          <span class="exam-field__label">考试名称 <em>*</em><span class="exam-count" data-count-for="modal.title">${len}/60</span></span>
          <input class="exam-input" maxlength="60" data-bind="modal.title" data-autofocus value="${esc(m.title || '')}" placeholder="如：高一物理 12 月月考">
        </label>
        <div class="exam-hint">创建后进入「组卷与设置」，可选择已有精品卷或从题库组卷。</div>
        ${modalErrorHtml(m)}
      </div>
      <div class="exam-modal__foot">
        <button type="button" class="btn btn--ghost" data-act="modal-close" ${m.busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="btn btn--primary${m.busy ? ' is-loading' : ''}" data-act="modal-confirm" data-modal-confirm ${String(m.title || '').trim() ? '' : 'disabled'}>创建并设置</button>
      </div>`, { title: '新建考试' });
  }
  if (m.type === 'picker') return pickerModalHtml(m);
  if (m.type === 'editor') {
    const body = m.loading
      ? `<div class="exam-modal__body"><div class="skeleton"></div><div class="exam-hint">正在启动复核编辑器…</div></div>`
      : m.error
        ? `<div class="exam-modal__body"><div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">复核编辑器打开失败：${esc(m.error)}</div></div></div>
           <div class="exam-modal__foot"><button type="button" class="btn btn--secondary" data-act="editor-retry">重试打开</button><button type="button" class="btn btn--ghost" data-act="modal-close">关闭</button></div>`
        : `<div class="exam-modal__body exam-modal__body--flush"><iframe class="exam-editor-frame" src="${esc(m.url)}" title="逐行复核编辑器"></iframe></div>`;
    return modalShell(body, { title: `逐行复核 · 第 ${m.no ?? '?'} 题 · ${m.bankId || ''}`, cls: 'exam-modal--editor' });
  }
  if (m.type === 'backfill') return backfillModalHtml(m);
  if (m.type === 'img') return imgModalHtml(m);
  if (m.type === 'cell') return cellModalHtml(m);
  if (m.type === 'audit') return auditModalHtml(m);
  if (m.type === 'batch') return batchModalHtml(m);
  return modalShell(`<div class="exam-modal__body"><div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">未知的对话框类型：${esc(String(m.type || '—'))}</div></div></div>
    <div class="exam-modal__foot"><button type="button" class="btn btn--ghost" data-act="modal-close">关闭</button></div>`, { title: '无法打开' });
}

function pickerPageWindow(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, '…', pages];
  if (page >= pages - 3) return [1, '…', pages - 4, pages - 3, pages - 2, pages - 1, pages];
  return [1, '…', page - 1, page, page + 1, '…', pages];
}

function pickerModalHtml(m) {
  const items = m.items || [];
  const qtype = m.qtype || 'all';
  const mode = m.mode === 'simple' ? 'simple' : 'full';
  const texts = m.texts || {};
  const pageSize = Number(m.pageSize) || 20;
  const page = Math.max(1, Number(m.page) || 1);
  const pages = Math.max(1, Number(m.pages) || 1);
  const start = (page - 1) * pageSize;
  const rows = items.map((item, idx) => (mode === 'simple'
    ? pickSimpleRowHtml(item, { selected: m.selected.includes(item.id), no: start + idx + 1, texts })
    : pickFullCardHtml(item, { selected: m.selected.includes(item.id), texts }))).join('');
  const picked = m.selected.map((id, idx) => `<div class="exam-picked-item"><span>${idx + 1}. ${esc(id)}</span><button type="button" class="text-btn text-btn--danger" data-act="picker-remove" data-id="${esc(id)}" aria-label="移除 ${esc(id)}">×</button></div>`).join('');
  const typeChips = [{ id: 'all', label: '全部' }, { id: '选择题', label: '选择题' }, { id: '实验题', label: '实验题' }, { id: '计算题', label: '计算题' }].map((t) => `<button type="button" class="chip${qtype === t.id ? ' is-on' : ''}" data-act="picker-type" data-type="${t.id}" aria-pressed="${qtype === t.id}">${esc(t.label)}</button>`).join('');
  const modeBtns = [{ id: 'full', label: '完整显示' }, { id: 'simple', label: '简化列表' }].map((item) => `<button type="button" data-act="picker-mode" data-mode="${item.id}" class="${mode === item.id ? 'is-active' : ''}" aria-pressed="${mode === item.id}">${esc(item.label)}</button>`).join('');
  const pageNums = pickerPageWindow(page, pages).map((n) => (n === '…'
    ? '<span class="exam-pick-ellipsis">…</span>'
    : `<button type="button" class="btn btn--ghost btn--sm${n === page ? ' is-active' : ''}" data-act="picker-page" data-page="${n}" aria-current="${n === page ? 'page' : 'false'}" ${m.loading ? 'disabled' : ''}>${n}</button>`)).join('');
  const pager = `<div class="exam-pick-pager">
      <span>共 ${Number(m.total) || 0} 题 · 第 ${page}/${pages} 页 · 每页 ${pageSize} 题</span>
      <span class="exam-pick-pages">
        <button type="button" class="btn btn--ghost btn--sm" data-act="picker-page" data-page="${page - 1}" ${page <= 1 || m.loading ? 'disabled' : ''}>上一页</button>
        ${pageNums}
        <button type="button" class="btn btn--ghost btn--sm" data-act="picker-page" data-page="${page + 1}" ${page >= pages || m.loading ? 'disabled' : ''}>下一页</button>
      </span>
    </div>`;
  const count = m.selected.length;
  const canConfirm = count >= 1 && count <= 100 && String(m.name || '').trim().length >= 1 && !m.busy;
  const listHtml = m.loading
    ? '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>'
    : (m.error ? `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">${esc(m.error)}</div></div>`
      : (rows || '<div class="empty"><strong>没有匹配的题目</strong><p>换个关键词或题型再试。</p></div>'));
  return modalShell(`
    <div class="exam-modal__body exam-modal__body--picker">
      <div class="exam-pick-tools">
        <input class="exam-input" type="search" placeholder="搜索题库（题号/题干/来源）" aria-label="搜索题库" data-bind="modal.q" data-autofocus value="${esc(m.q || '')}">
        <div class="exam-pick-filters">
          <div class="exam-row" role="group" aria-label="题型筛选">${typeChips}</div>
          <div class="segmented exam-pick-mode" role="group" aria-label="显示样式">${modeBtns}</div>
        </div>
      </div>
      <div class="exam-picker-grid">
        <div class="exam-pick-left">
          <div class="exam-pick-list exam-pick-list--${mode}">${listHtml}</div>
          ${pager}
        </div>
        <div class="exam-picker-side exam-pick-side">
          <div class="exam-block-head" style="margin-bottom:0"><h3>已选 ${count}/100</h3>${count ? '<button type="button" class="text-btn" data-act="picker-clear">清空</button>' : ''}</div>
          <div class="exam-picked-list">${picked || '<div class="exam-hint">从左侧勾选题目，按勾选顺序加入试卷。</div>'}</div>
          <label class="exam-field"><span class="exam-field__label">保存为精品卷名称 <em>*</em></span><input class="exam-input" maxlength="60" data-bind="modal.name" value="${esc(m.name || '')}"></label>
          <div class="exam-hint">确定后会从题库组卷并保存为精品卷（新卷），同时绑定到本场考试。</div>
        </div>
      </div>
      ${count > 100 ? `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">最多 100 题，请先移除部分题目。</div></div>` : ''}
      ${modalErrorHtml(m)}
    </div>
    <div class="exam-modal__foot">
      <button type="button" class="btn btn--ghost" data-act="modal-close" ${m.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="btn btn--primary${m.busy ? ' is-loading' : ''}" data-act="picker-confirm" ${canConfirm ? '' : 'disabled'}>确定加入（${count} 题）</button>
    </div>`, { title: '从题库组卷', cls: 'exam-modal--picker' });
}

function backfillModalHtml(m) {
  const rows = m.rows || [];
  const keyRows = S.keys?.rows || [];
  const noOf = (bankId) => keyRows.find((row) => row.bankId === bankId)?.no ?? '?';
  const hasHuman = rows.some((row) => row.reason === 'human-source') || rows.some((row) => row.answerSource === 'human');
  const updateCount = rows.filter((row) => row.action === 'update').length;
  const actionCell = (row) => {
    if (row.action === 'update') {
      if (row.mode === 'analysis-only') return `<span class="tag tag--blue">补解析</span> <span class="exam-hint">${esc(REASON_SKIP_TEXT[row.reason] || '保留人工答案')} · 来源改 AI</span>`;
      return '<span class="tag tag--blue">更新</span>';
    }
    if (row.action === 'skip') return `<span class="tag tag--gold">跳过</span> <span class="exam-hint">${esc(REASON_SKIP_TEXT[row.reason] || row.reason || '')}</span>`;
    return `<span class="tag tag--red">错误</span> <span class="exam-hint">${esc(REASON_SKIP_TEXT[row.reason] || row.reason || '')}</span>`;
  };
  const tableHtml = rows.length
    ? `<div class="exam-table-scroll"><table class="exam-table"><thead><tr><th>题号</th><th>bankId</th><th>将执行</th><th>涉及文件</th></tr></thead><tbody>
        ${rows.map((row) => `<tr>
          <td class="exam-mono">${esc(noOf(row.bankId))}</td>
          <td class="exam-mono">${esc(row.bankId)}</td>
          <td>${actionCell(row)}</td>
          <td class="exam-mono exam-hint">${esc((row.files || []).join(' / ') || '—')}${row.backup ? ` · 备份 ${esc(row.backup)}` : ''}</td>
        </tr>`).join('')}
      </tbody></table></div>`
    : '';
  const loadingHtml = m.loading
    ? `<div class="exam-backfill-loading"><div class="skeleton"></div><div class="exam-hint">正在生成回填预检清单…</div></div>`
    : '';
  const emptyHtml = !m.loading && !m.error && !rows.length
    ? `<div class="empty"><strong>暂无可回填题目</strong><p>题目均已回填，或人工来源仍为完整答案（已含解析）。</p></div>`
    : '';
  if (m.done) {
    const s = m.result?.summary || {};
    return modalShell(`
      <div class="exam-modal__body">
        <div class="alert alert--ok"><span class="alert__icon">✓</span><div class="alert__body">回填完成：更新 ${Number(s.update) || 0} 题 · 跳过 ${Number(s.skip) || 0} 题 · 错误 ${Number(s.error) || 0} 题${s.backup ? ` · 备份 <span class="exam-mono">${esc(s.backup)}</span>` : ''}</div></div>
        ${tableHtml || emptyHtml}
        ${modalErrorHtml(m)}
      </div>
      <div class="exam-modal__foot"><button type="button" class="btn btn--primary" data-act="modal-close">完成</button></div>`, { title: '回填题库 · 执行结果', cls: 'exam-modal--wide' });
  }
  return modalShell(`
    <div class="exam-modal__body">
      <div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">回填会写入题库 q.tex 与 meta.yml，并先自动备份；人工来源已有答案解析默认跳过，若仅有答案缺少解析则只补解析（保留人工答案，来源改标 AI）。</div></div>
      ${loadingHtml}
      ${tableHtml}
      ${emptyHtml}
      ${hasHuman ? `<label class="exam-switch"><input type="checkbox" data-check="modal.includeHuman" ${m.includeHuman ? 'checked' : ''}><span>同时覆盖人工来源答案（不推荐）</span></label>` : ''}
      ${m.includeHuman ? `<label class="exam-field"><span class="exam-field__label">请键入考试标题 <b class="exam-mono">${esc(S.detail?.exam?.title || '')}</b> 以确认</span><input class="exam-input" data-bind="modal.typed" value="${esc(m.typed || '')}" autocomplete="off"></label>` : ''}
      ${m.error && !rows.length ? `<div class="exam-row"><button type="button" class="btn btn--secondary btn--sm" data-act="backfill-retry">重新预检</button></div>` : ''}
      ${modalErrorHtml(m)}
    </div>
    <div class="exam-modal__foot">
      <button type="button" class="btn btn--ghost" data-act="modal-close" ${m.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="btn btn--primary${m.busy ? ' is-loading' : ''}" data-act="backfill-confirm" data-modal-confirm ${(!updateCount || m.loading || m.busy || (m.includeHuman && String(m.typed || '').trim() !== S.detail?.exam?.title)) ? 'disabled' : ''}>${m.loading ? '正在预检…' : `确认回填（${updateCount} 题）`}</button>
    </div>`, { title: '回填题库 · 预检', cls: 'exam-modal--wide' });
}

function imgModalHtml(m) {
  const items = m.items || [];
  const item = items[m.idx] || { src: '', caption: '' };
  return `<div class="exam-modal exam-modal--img" role="dialog" aria-modal="true" aria-label="图片查看器">
    <div class="exam-img-bar">
      <button type="button" class="icon-btn" data-act="img-prev" aria-label="上一张">‹</button>
      <span class="exam-hint exam-mono">${m.idx + 1} / ${items.length}</span>
      <button type="button" class="icon-btn" data-act="img-next" aria-label="下一张">›</button>
      <button type="button" class="icon-btn" data-act="zoom-in" aria-label="放大">＋</button>
      <button type="button" class="icon-btn" data-act="zoom-out" aria-label="缩小">－</button>
      <button type="button" class="icon-btn" data-act="zoom-fit" aria-label="复位">0</button>
      <span class="exam-hint">${esc(item.caption || '')}</span>
      <button type="button" class="btn btn--ghost btn--sm" data-act="modal-close">关闭</button>
    </div>
    <div class="exam-img-full"><img src="${esc(item.src)}" alt="${esc(item.caption || '图片')}" data-img-main style="transform:scale(${m.zoom || 1}) rotate(${m.rot || 0}deg)"></div>
  </div>`;
}

function cellModalHtml(m) {
  const { student, item } = findStudentItem(m.studentKey, m.bankId);
  if (!student || !item) {
    return modalShell(`<div class="exam-modal__body"><div class="empty"><strong>找不到该题记录</strong></div></div><div class="exam-modal__foot"><button type="button" class="btn btn--ghost" data-act="modal-close">关闭</button></div>`, { title: '答案查看与改分', cls: 'exam-modal--wide' });
  }
  const readonly = ['published', 'archived'].includes(S.detail.derived.status) || !item.scanId;
  const manual = item.manual || null;
  const subs = Array.isArray(item.subs) ? item.subs : [];
  const canManual = Boolean(item.scanId && item.groupId);
  const img = m.cellImg
    ? `<img src="${esc(m.cellImg)}" alt="答题区" style="max-width:100%;max-height:240px;object-fit:contain;border:1px solid var(--sep);border-radius:var(--r-sm);background:var(--bg-2)">`
    : `<div class="exam-hint">${item.scanId ? '答题区图片暂不可用，可到「上传答题卡」查看整页预览。' : '该题未提交答题卡（未交/未答），无原图。'}</div>`;
  const subsTable = subs.length
    ? `<table class="exam-subs-mini"><thead><tr><th>小问</th><th>判定</th><th>学生作答</th><th class="is-num">得分/满分</th></tr></thead><tbody>
        ${subs.map((s) => `<tr><td class="exam-mono">${esc(s.sub)}</td><td>${esc(VERDICT_TEXT[s.verdict] || s.verdict || '—')}</td><td class="is-ans" title="${esc(s.studentAnswer || '')}">${esc(s.studentAnswer || '—')}</td><td class="is-num exam-mono">${esc(s.score ?? '—')}/${esc(s.max ?? '—')}</td></tr>`).join('')}
      </tbody></table>`
    : '';
  return modalShell(`
    <div class="exam-modal__body">
      <div class="exam-row exam-row--between">
        <div>
          <div class="exam-section-title" style="margin-bottom:2px">${esc(student.name || student.studentNo || '未识别')} · 第 ${esc(item.no)} 题</div>
          <div class="exam-hint exam-mono">${esc(item.bankId)} · 来源 ${esc(SOURCE_TEXT[item.source] || '无')} · 判定 ${esc(VERDICT_TEXT[item.verdict] || item.verdict || '—')}</div>
        </div>
        <span class="tag ${item.source === 'manual' ? 'tag--red' : 'tag--blue'}">${esc(item.score)} / ${esc(item.max)}</span>
      </div>
      ${img}
      ${subsTable}
      ${manual ? `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">已由 <b>${esc(manual.by || '—')}</b> 于 <span class="exam-mono">${esc(fmtTime(manual.at))}</span> 人工改判为 <b class="exam-mono">${esc(manual.score)}</b> 分${manual.comment ? ` · ${esc(manual.comment)}` : ''}</div></div>` : ''}
      ${canManual ? `<div class="exam-row" style="align-items:flex-end">
        <label class="exam-field" style="width:140px"><span class="exam-field__label">人工改分（0–${esc(item.max)}）</span><input class="exam-input" type="number" step="0.5" min="0" max="${esc(item.max)}" data-bind="modal.score" value="${esc(m.score ?? '')}" ${readonly ? 'disabled' : ''}></label>
        <label class="exam-field exam-grow"><span class="exam-field__label">评语（≤200 字）</span><input class="exam-input" maxlength="200" data-bind="modal.comment" value="${esc(m.comment || '')}" ${readonly ? 'disabled' : ''}></label>
      </div>
      ${readonly ? `<div class="exam-hint">成绩已发布/归档，仅可查看；如需改分请先重开成绩。</div>` : ''}
      <span class="exam-error-text" id="exam-cell-err">${esc(m.error || '')}</span>` : ''}
      ${canManual && !readonly ? `<div class="exam-row"><button type="button" class="text-btn" data-act="cell-goto-manual" data-bank="${esc(item.bankId)}">去人工阅卷批改本题</button></div>` : ''}
    </div>
    <div class="exam-modal__foot">
      <button type="button" class="btn btn--ghost" data-act="modal-close">关闭</button>
      ${canManual && !readonly ? `<button type="button" class="btn btn--primary${m.busy ? ' is-loading' : ''}" data-act="cell-save" ${m.busy ? 'disabled' : ''}>保存改分</button>` : ''}
    </div>`, { title: '答案查看与改分', cls: 'exam-modal--wide' });
}

function auditModalHtml(m) {
  const entries = m.entries || [];
  const rows = entries.map((e) => `<tr><td class="exam-mono">${esc(fmtTime(e.at))}</td><td>${esc(e.by || '—')}</td><td><span class="tag tag--neutral">${esc(e.action || '')}</span></td><td>${esc(e.detail || '')}</td></tr>`).join('');
  return modalShell(`<div class="exam-modal__body">
      ${m.loading ? '<div class="skeleton"></div>' : (rows ? `<div class="exam-table-scroll"><table class="exam-table"><thead><tr><th>时间</th><th>署名</th><th>动作</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty"><strong>暂无操作记录</strong></div>')}
      ${modalErrorHtml(m)}
    </div>
    <div class="exam-modal__foot"><button type="button" class="btn btn--ghost" data-act="modal-close">关闭</button></div>`, { title: '操作记录', cls: 'exam-modal--wide' });
}

function batchModalHtml(m) {
  const items = m.items || [];
  const rows = items.slice(0, 12).map((it) => `<tr><td class="exam-mono">第 ${esc(it.no)} 题</td><td>${esc(it.name || it.studentNo || '—')}</td><td class="is-num exam-mono">${esc(it.aiScore)}/${esc(it.max)}</td></tr>`).join('');
  return modalShell(`<div class="exam-modal__body">
      <div class="exam-hint">把当前 ${items.length} 份的 AI 建议分确认为人工判定；无判定项不参与批量确认。</div>
      <div class="exam-table-scroll"><table class="exam-table"><thead><tr><th>题号</th><th>学生</th><th class="is-num">AI 建议分</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${items.length > 12 ? `<div class="exam-hint">仅显示前 12 条，共 ${items.length} 条。</div>` : ''}
      <label class="exam-field"><span class="exam-field__label">署名 <em>*</em></span><input class="exam-input" maxlength="30" data-bind="modal.by" value="${esc(m.by ?? getBy())}"></label>
      ${modalErrorHtml(m)}
    </div>
    <div class="exam-modal__foot">
      <button type="button" class="btn btn--ghost" data-act="modal-close" ${m.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="btn btn--primary${m.busy ? ' is-loading' : ''}" data-act="modal-confirm" data-modal-confirm ${m.busy ? 'disabled' : ''}>确认 ${items.length} 份</button>
    </div>`, { title: '批量确认 AI 建议分', cls: 'exam-modal--wide' });
}

function renderModal() {
  if (!modalRoot) return;
  const m = S.ui.modal;
  if (!m) {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
    return;
  }
  const inner = modalHtml(m);
  if (!inner) {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
    return;
  }
  const prevList = m.type === 'picker' ? modalRoot.querySelector('.exam-pick-list') : null;
  const prevPicked = m.type === 'picker' ? modalRoot.querySelector('.exam-picked-list') : null;
  const keepScroll = prevList ? { list: prevList.scrollTop, picked: prevPicked ? prevPicked.scrollTop : 0 } : null;
  modalRoot.hidden = false;
  const active = document.activeElement;
  const inside = modalRoot.contains(active);
  const prevSel = inside && active?.dataset?.bind ? `[data-bind="${active.dataset.bind}"]` : null;
  modalRoot.innerHTML = `<div class="exam-modal-scrim" data-act="modal-scrim"></div>${inner}`;
  if (keepScroll) {
    const nl = modalRoot.querySelector('.exam-pick-list');
    if (nl) nl.scrollTop = keepScroll.list;
    const np = modalRoot.querySelector('.exam-picked-list');
    if (np) np.scrollTop = keepScroll.picked;
  }
  if (!inside) {
    const first = modalRoot.querySelector('[data-autofocus]') || modalRoot.querySelector('.exam-modal input, .exam-modal select, .exam-modal textarea, .exam-modal button');
    if (first) { try { first.focus(); } catch { /* ignore */ } }
  } else if (prevSel) {
    const again = modalRoot.querySelector(prevSel);
    if (again) { try { again.focus(); } catch { /* ignore */ } }
  }
  applyImgTransform();
}

function openModal(modal) {
  S.ui.lastFocus = document.activeElement;
  S.ui.modal = modal;
  renderModal();
}

function closeModal(options = {}) {
  const m = S.ui.modal;
  if (!m) return;
  if (m.type === 'editor' && !options.silent) {
    closeEditorModal();
    return;
  }
  S.ui.modal = null;
  renderModal();
  if (!options.silent && S.ui.lastFocus && typeof S.ui.lastFocus.focus === 'function') {
    try { S.ui.lastFocus.focus(); } catch { /* ignore */ }
  }
  if (m.onClose) { try { m.onClose(); } catch { /* ignore */ } }
}

async function closeEditorModal() {
  const m = S.ui.modal;
  S.ui.modal = null;
  renderModal();
  if (m?.type === 'editor') {
    try { await examApi(`/${encodeURIComponent(S.examId)}/keys/editor/close`, { method: 'POST', body: { by: getBy() } }); } catch { /* ignore */ }
    try { await loadKeys(); } catch { /* ignore */ }
    renderPanelOnly();
  }
}

function applyImgTransform() {
  const m = S.ui.modal;
  if (m && m.type === 'img') {
    const img = modalRoot?.querySelector('[data-img-main]');
    if (img) img.style.transform = `scale(${m.zoom || 1}) rotate(${m.rot || 0}deg)`;
    return;
  }
  if (S.view === 'exam' && S.stage === 'scans') {
    const img = document.querySelector('#exam-stage-panel [data-img-main]');
    if (img) img.style.transform = `scale(${S.scans.zoom || 1}) rotate(${S.scans.rot || 0}deg)`;
  }
}

/* ---------- 模态具体动作 ---------- */

function openNewExamModal() {
  openModal({ type: 'new-exam', title: '', busy: false, error: '' });
}

async function confirmNewExam() {
  const m = S.ui.modal;
  if (!m || m.type !== 'new-exam' || m.busy) return;
  const title = String(m.title || '').trim();
  if (!title || title.length > 60) { m.error = '请输入 1–60 字的考试名称'; renderModal(); return; }
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    const data = await examApi('', { method: 'POST', body: { by: getBy(), title } });
    S.ui.modal = null;
    renderModal();
    toast('考试已创建', 'ok');
    S.list.loaded = false;
    void loadList();
    await openExam(data.exam.id, 'setup');
  } catch (error) {
    m.busy = false;
    m.error = errorMessage(error);
    renderModal();
  }
}

function openPickerModal() {
  const m = {
    type: 'picker', q: '', qtype: 'all', mode: pickStylePref(), page: 1, pageSize: 20,
    items: [], texts: {}, total: 0, pages: 1,
    loading: true, error: '', selected: [], name: S.detail?.exam?.title || '', parent: null, busy: false, reqId: 0, _timer: null
  };
  openModal(m);
  void loadPicker();
}

async function loadPicker() {
  const m = S.ui.modal;
  if (!m || m.type !== 'picker') return;
  const reqId = ++m.reqId;
  m.loading = true;
  m.error = '';
  renderModal();
  try {
    const data = await v2Api('/items', { query: { q: m.q.trim() || undefined, types: m.qtype && m.qtype !== 'all' ? m.qtype : undefined, page: m.page, pageSize: m.pageSize } });
    if (S.ui.modal !== m || reqId !== m.reqId) return;
    const items = Array.isArray(data.items) ? data.items : [];
    let texts = {};
    if (items.length) {
      try {
        const res = await request(`${API_PREFIX}/item-texts`, { method: 'POST', body: { ids: items.map((it) => it.id) } });
        if (res && res.ok === true && res.texts && typeof res.texts === 'object') texts = res.texts;
      } catch { /* 原文取不到时卡片回退 excerpt 摘要 */ }
    }
    if (S.ui.modal !== m || reqId !== m.reqId) return;
    m.items = items;
    m.texts = texts;
    m.total = Number(data.total) || items.length;
    m.pages = Math.max(1, Number(data.pages) || Math.ceil(m.total / m.pageSize) || 1);
    m.loading = false;
  } catch (error) {
    if (S.ui.modal !== m || reqId !== m.reqId) return;
    m.loading = false;
    m.error = errorMessage(error);
  }
  renderModal();
}

async function confirmPicker() {
  const m = S.ui.modal;
  if (!m || m.type !== 'picker' || m.busy) return;
  if (!m.selected.length || m.selected.length > 100) { m.error = '请选择 1–100 题'; renderModal(); return; }
  const name = String(m.name || '').trim();
  if (!name || name.length > 60) { m.error = '请填写 1–60 字的精品卷名称'; renderModal(); return; }
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/paper`, { method: 'POST', body: { by: getBy(), mode: 'compose', ids: m.selected, name, parent: m.parent, saveToPaper: true } });
    S.ui.modal = null;
    renderModal();
    applyExamPatch(data);
    S.paper = null;
    S.papersNodes = null;
    await loadPaper();
    await loadPapersTree();
    toast(`已加入试卷并保存为精品卷（${m.selected.length} 题）`, 'ok');
    render();
    void loadList();
  } catch (error) {
    m.busy = false;
    m.error = errorMessage(error);
    renderModal();
  }
}

function applyExamPatch(data) {
  if (!data || !S.detail) return;
  if (data.exam) S.detail.exam = data.exam;
  if (data.derived) S.detail.derived = data.derived;
  if (data.renderHash) S.detail.renderHash = data.renderHash;
  void loadList({ force: true });
}

function openConfirm(modal) {
  openModal({ type: 'confirm', danger: false, ...modal });
}

async function runModalConfirm() {
  const m = S.ui.modal;
  if (!m || m.busy) return;
  if (m.byField && !setBy(m.by)) { m.error = '请填写 1–30 字署名'; renderModal(); return; }
  if (m.type === 'new-exam') { await confirmNewExam(); return; }
  if (m.type === 'batch') { await confirmBatch(m); return; }
  if (m.type !== 'confirm') return;
  if (m.requireText && String(m.typed || '').trim() !== m.requireText) return;
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    await m.onConfirm(m);
    if (S.ui.modal === m) { S.ui.modal = null; renderModal(); }
  } catch (error) {
    if (S.ui.modal === m) {
      m.busy = false;
      m.error = errorMessage(error);
      renderModal();
    }
    toast(`操作失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- 编辑器 ---------- */

async function openEditorModal(bankId) {
  const row = (S.keys?.rows || []).find((r) => r.bankId === bankId);
  const m = { type: 'editor', bankId, no: row?.no, url: '', loading: true, error: '' };
  openModal(m);
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/editor/open`, { method: 'POST', body: { by: getBy(), open: bankId } });
    if (S.ui.modal !== m) return;
    m.loading = false;
    m.baseUrl = data.url;
    m.url = `${data.url}${data.url.includes('?') ? '&' : '?'}open=${encodeURIComponent(bankId)}`;
  } catch (error) {
    if (S.ui.modal !== m) return;
    m.loading = false;
    m.error = errorMessage(error);
  }
  renderModal();
}

/* ---------- 回填 ---------- */

async function openBackfillModal() {
  const status = S.detail?.derived?.status || '';
  if (!['keysLocked', 'scanReady', 'graded'].includes(status)) {
    toast(`需先完成答案锁定（当前：${statusMeta(status).label}）`, 'warn');
    return;
  }
  const m = { type: 'backfill', rows: [], loading: true, includeHuman: false, typed: '', busy: false, error: '', done: false, result: null };
  openModal(m);
  try {
    const data = await requestWithTimeout(`${EXAM_BASE}/${encodeURIComponent(S.examId)}/keys/backfill`, { method: 'POST', body: { by: getBy(), dryRun: true, includeHuman: false } }, 30000);
    if (S.ui.modal !== m) return;
    m.rows = Array.isArray(data.rows) ? data.rows : [];
    m.loading = false;
    m.error = '';
  } catch (error) {
    if (S.ui.modal !== m) return;
    m.rows = [];
    m.loading = false;
    m.error = errorMessage(error);
  }
  renderModal();
}

async function reloadBackfillDry(m) {
  if (!m || m.type !== 'backfill') return;
  m.loading = true;
  m.error = '';
  renderModal();
  try {
    const data = await requestWithTimeout(`${EXAM_BASE}/${encodeURIComponent(S.examId)}/keys/backfill`, { method: 'POST', body: { by: getBy(), dryRun: true, includeHuman: m.includeHuman === true } }, 30000);
    if (S.ui.modal !== m) return;
    m.rows = Array.isArray(data.rows) ? data.rows : [];
    m.loading = false;
    m.error = '';
  } catch (error) {
    if (S.ui.modal !== m) return;
    m.loading = false;
    m.rows = [];
    m.error = errorMessage(error);
  }
  renderModal();
}

async function runBackfillConfirm() {
  const m = S.ui.modal;
  if (!m || m.type !== 'backfill' || m.busy || m.loading) return;
  const examTitle = S.detail?.exam?.title || '';
  if (m.includeHuman && String(m.typed || '').trim() !== examTitle) { m.error = '请键入考试标题以确认覆盖人工来源'; renderModal(); return; }
  const count = (m.rows || []).filter((row) => row.action === 'update').length;
  if (!count) return;
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    const timeoutMs = Math.min(30 * 60 * 1000, 30000 + count * 190000);
    const data = await requestWithTimeout(`${EXAM_BASE}/${encodeURIComponent(S.examId)}/keys/backfill`, { method: 'POST', body: { by: getBy(), dryRun: false, includeHuman: m.includeHuman === true } }, timeoutMs);
    m.busy = false;
    m.done = true;
    m.result = { rows: Array.isArray(data.rows) ? data.rows : [], summary: data.summary || {} };
    m.rows = m.result.rows;
    if (S.ui.modal === m) renderModal();
    const analysisOnlyCount = m.rows.filter((row) => row.mode === 'analysis-only' && row.ok !== false && row.action !== 'error').length;
    toast(`回填完成：更新 ${Number(data.summary?.update) || 0} 题${analysisOnlyCount ? `（其中补解析 ${analysisOnlyCount} 题）` : ''}`, 'ok');
    try { await loadKeys(); } catch { /* ignore */ }
    try { await loadDetail({ syncForm: false }); } catch { /* ignore */ }
    renderPanelOnly();
  } catch (error) {
    m.busy = false;
    m.error = errorMessage(error);
    renderModal();
    toast(`回填失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- 发布 / 重开 / 归档 ---------- */

function openPublishModal() {
  const results = S.results;
  const exam = S.detail.exam;
  const hash = String(S.detail.renderHash || '').slice(0, 8);
  const backfill = S.ui.publishBackfill === true;
  const statsPath = (exam.paper?.ids || []).slice(0, 2).map((id) => `bank/${id}/_stats/exams/${exam.id}.json`).join(' 等 ');
  openConfirm({
    title: '发布成绩',
    bodyHtml: `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">学生 <b>${Number(results?.overview?.present) || 0}</b> 人 · 题目 <b>${(results?.questions || []).length}</b> 题 · 统计文件将写入 <span class="exam-mono">${esc(statsPath)}</span> · 是否回填答案：<b>${backfill ? '是' : '否'}</b> · resultsHash <span class="exam-mono">${esc(hash)}</span></div></div>
      <div class="exam-hint">发布后成绩锁定，重开需填写原因；统计文件不含学生姓名与学号。</div>`,
    confirmLabel: backfill ? '确认发布并回填' : '确认发布',
    byField: true,
    by: getBy(),
    wide: false,
    onConfirm: async (m) => {
      const data = await examApi(`/${encodeURIComponent(S.examId)}/publish`, { method: 'POST', body: { by: getBy(), backfillAnswers: backfill, includeHuman: false } });
      applyExamPatch(data);
      toast(data.alreadyPublished ? '成绩此前已发布' : '成绩已发布', 'ok');
      await loadDetail({ syncForm: false });
      await loadResults();
      await loadGrade().catch(() => {});
      S.resultsUi.exportMenu = false;
      render();
      void loadList();
    }
  });
}

function openReopenModal() {
  const m = { type: 'confirm', title: '重开成绩', confirmLabel: '重开', danger: true, byField: true, by: getBy(), reason: '', typed: '', busy: false, error: '' };
  m.bodyHtml = () => `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">重开会把成绩退回「待发布」，已写入题库的统计文件保留（下次发布覆盖并先备份）。</div></div>
    <label class="exam-field"><span class="exam-field__label">重开原因 <em>*</em>（1–200 字）<span class="exam-count" data-count-for="modal.reason">${String(m.reason || '').length}/200</span></span>
      <textarea class="exam-textarea" maxlength="200" data-bind="modal.reason" data-autofocus placeholder="例如：人工复核发现第 2 题漏判">${esc(m.reason || '')}</textarea>
    </label>`;
  m.onConfirm = async (mm) => {
    const reason = String(mm.reason || '').trim();
    if (!reason || reason.length > 200) throw new ExamError(400, 'bad-request', '请填写 1–200 字重开原因');
    const data = await examApi(`/${encodeURIComponent(S.examId)}/reopen`, { method: 'POST', body: { by: getBy(), reason } });
    applyExamPatch(data);
    toast('已重开成绩', 'ok');
    await loadDetail({ syncForm: false });
    await loadResults();
    render();
    void loadList();
  };
  openModal(m);
}

function openArchiveModal() {
  openConfirm({
    title: '归档考试',
    bodyHtml: `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">归档后本场考试只读：不可改分、不可重开，仅可查看与导出。</div></div>`,
    confirmLabel: '归档',
    byField: true,
    by: getBy(),
    onConfirm: async () => {
      const data = await examApi(`/${encodeURIComponent(S.examId)}/archive`, { method: 'POST', body: { by: getBy() } });
      applyExamPatch(data);
      toast('已归档', 'ok');
      await loadDetail({ syncForm: false });
      await loadResults().catch(() => {});
      render();
      void loadList();
    }
  });
}

/* ========================================================================== *
 * 业务动作
 * ========================================================================== */

/* ---------- 列表 ---------- */

async function onOpenExamCard(id) {
  if (!id) return;
  const route = { examId: id, stage: '' };
  await openExam(id, '');
  if (route) { /* noop */ }
}

/* ---------- ① setup ---------- */

function setSetupBusy(flag) { S.ui.busy['save-config'] = flag; renderPanelOnly(); }

async function saveConfig(options = {}) {
  const next = options.next === true;
  const title = String(S.setupUi.title || '').trim();
  if (!title || title.length > 60) { S.setupUi.titleError = '考试名称需为 1–60 字'; render(); return; }
  S.setupUi.titleError = '';
  const questions = S.paper?.questions || [];
  if (!questions.length) { toast('请先选择或组卷', 'warn'); return; }
  let invalid = 0;
  const perQuestion = questions.map((q) => {
    const score = parseScoreValue(S.setupUi.scores[q.bankId]);
    if (!Number.isFinite(score)) invalid += 1;
    const type = String(S.setupUi.types[q.bankId] ?? q.type ?? '').trim();
    return { bankId: q.bankId, score: Number.isFinite(score) ? score : 0, ...(type ? { type } : {}) };
  });
  if (invalid > 0) {
    toast(`有 ${invalid} 题分值未填或非法`, 'bad');
    renderPanelOnly();
    return;
  }
  const durationRaw = String(S.setupUi.durationMin ?? '').trim();
  const durationMin = durationRaw === '' ? null : Number(durationRaw);
  if (durationMin !== null && (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 600)) { toast('时长需为 1–600 的整数分钟', 'bad'); return; }
  const payload = {
    by: getBy(),
    title,
    examAt: S.setupUi.examAt ? String(S.setupUi.examAt).slice(0, 16) : null,
    durationMin,
    classId: String(S.setupUi.classId || '').trim(),
    note: String(S.setupUi.note || ''),
    totalScore: scoreSum(),
    perQuestion
  };
  setSetupBusy(true);
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/config`, { method: 'PUT', body: payload });
    applyExamPatch(data);
    S.setupUi.dirty = false;
    S.check = null;
    await loadPaper();
    await loadDetail({ syncForm: false });
    toast('配置已保存', 'ok');
    S.ui.busy['save-config'] = false;
    if (next) {
      const unlock = stageUnlock('artifacts');
      if (unlock.ok) {
        S.stage = 'artifacts';
        syncHash();
        render();
        await ensureStageData(S._token);
        return;
      }
      if (unlock.reason) toast(unlock.reason, 'warn');
    }
    render();
  } catch (error) {
    S.ui.busy['save-config'] = false;
    if (error.status === 409) {
      toast(`当前状态不可编辑配置：${errorMessage(error)}`, 'bad');
    } else {
      toast(`保存失败：${errorMessage(error)}`, 'bad');
    }
    renderPanelOnly();
  }
}

async function patchBasic() {
  const exam = S.detail?.exam;
  if (!exam) return;
  const status = S.detail.derived.status;
  if (['grading', 'graded', 'published', 'archived'].includes(status)) return;
  const locked = ['keysLocked', 'scanReady'].includes(status);
  const payload = { by: getBy() };
  if (S.setupUi.note !== (exam.config?.note || '')) payload.note = S.setupUi.note;
  if (!locked) {
    if (S.setupUi.title && S.setupUi.title !== exam.title) payload.title = S.setupUi.title;
    const examAt = S.setupUi.examAt ? String(S.setupUi.examAt).slice(0, 16) : null;
    if ((examAt || null) !== (exam.config?.examAt || null)) payload.examAt = examAt;
    const durationRaw = String(S.setupUi.durationMin ?? '').trim();
    const durationMin = durationRaw === '' ? null : Number(durationRaw);
    if (Number.isInteger(durationMin) && durationMin >= 1 && durationMin <= 600 && durationMin !== (exam.config?.durationMin ?? null)) payload.durationMin = durationMin;
    if (S.setupUi.classId !== (exam.config?.classId || '')) payload.classId = S.setupUi.classId;
  }
  if (Object.keys(payload).length <= 1) return;
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}`, { method: 'PATCH', body: payload });
    applyExamPatch(data);
  } catch { /* 草稿自动保存失败不打断输入 */ }
}

async function bindExistingPaper(paperId) {
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/paper`, { method: 'POST', body: { by: getBy(), mode: 'existing', paperId } });
    applyExamPatch(data);
    S.paper = null;
    await loadPaper();
    await loadDetail({ syncForm: false });
    toast('试卷已绑定', 'ok');
    render();
  } catch (error) {
    toast(`绑定试卷失败：${errorMessage(error)}`, 'bad');
  }
}

function pickPaper(paperId) {
  const node = (S.papersNodes || []).find((n) => n.id === paperId);
  if (!node) return;
  const current = S.detail?.exam?.paper;
  if (current && current.paperId === paperId) return;
  if (current && S.detail.derived.status !== 'draft') {
    openConfirm({
      title: '更换试卷',
      bodyHtml: `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">更换试卷会重置逐题分值，是否继续？</div></div>`,
      confirmLabel: '更换并重置分值',
      onConfirm: async () => { await bindExistingPaper(paperId); }
    });
    return;
  }
  void bindExistingPaper(paperId);
}

function parseRosterText() {
  const text = String(S.setupUi.rosterText || '');
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const rows = [];
  const errors = [];
  const seen = new Set();
  const noRe = /^[A-Za-z0-9._-]{1,30}$/;
  lines.forEach((line, idx) => {
    const parts = line.split(/[\t,，;；]+/).map((part) => part.trim());
    const studentNo = parts[0] || '';
    const name = parts[1] || '';
    const seatNo = parts[2] || '';
    if (!noRe.test(studentNo)) { errors.push(`第 ${idx + 1} 行：学号不合法（仅字母数字 ._-，1–30 字）`); return; }
    if (seen.has(studentNo)) { errors.push(`第 ${idx + 1} 行：学号 ${studentNo} 重复`); return; }
    if (name.length > 20) { errors.push(`第 ${idx + 1} 行：姓名超过 20 字`); return; }
    if (seatNo.length > 10) { errors.push(`第 ${idx + 1} 行：座号超过 10 字`); return; }
    seen.add(studentNo);
    rows.push({ studentNo, name, seatNo });
  });
  S.setupUi.rosterPreview = { rows, errors };
  render();
}

async function saveRoster() {
  const preview = S.setupUi.rosterPreview;
  if (!preview || !preview.rows.length) { toast('请先解析名单预览', 'warn'); return; }
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/roster`, { method: 'PUT', body: { by: getBy(), mode: 'replace', rows: preview.rows } });
    if (data.roster) S.detail.exam.roster = data.roster;
    if (data.derived) S.detail.derived = data.derived;
    S.setupUi.rosterPreview = null;
    S.scans.absent = new Set((data.roster || []).filter((row) => row.absent === true).map((row) => String(row.studentNo)));
    toast(`名单已保存（${preview.rows.length} 人）`, 'ok');
    await loadDetail({ syncForm: false });
    render();
  } catch (error) {
    toast(`保存名单失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- ② artifacts ---------- */

async function startArtifact(kind, regenerate = false) {
  if (!S.detail) return;
  const busyKey = `gen-${kind}`;
  S.ui.busy[busyKey] = true;
  renderPanelOnly();
  try {
    const path = kind === 'paper' ? '/paper/export' : '/cards';
    const body = { by: getBy() };
    if (regenerate) body.regenerate = true;
    const data = await examApi(`/${encodeURIComponent(S.examId)}${path}`, { method: 'POST', body });
    S.ui.busy[busyKey] = false;
    if (data.reused && data.artifact) {
      toast(kind === 'paper' ? '已复用现有考试卷' : '已复用现有答题卡', 'info');
      await refreshAll();
      return;
    }
    const jobId = data.jobId;
    S.activeJobs[kind] = jobId;
    S.jobs[jobId] = { id: jobId, status: 'running', stage: '排队中', percent: 0 };
    renderPanelOnly();
    startJobPoll(`artifact-${kind}`, jobId, async (job) => {
      if (S.activeJobs[kind] === jobId) delete S.activeJobs[kind];
      if (job.status === 'done') toast(kind === 'paper' ? '考试卷已生成' : '答题卡已生成', 'ok');
      else if (job.status === 'cancelled') toast('已取消生成', 'info');
      else toast(`${kind === 'paper' ? '考试卷' : '答题卡'}生成失败：${job.error || '未知错误'}`, 'bad');
      await loadDetail({ syncForm: false });
      await Promise.all([loadArtifacts(), loadCheck()]);
      render();
    });
  } catch (error) {
    S.ui.busy[busyKey] = false;
    toast(`生成失败：${errorMessage(error)}`, 'bad');
    renderPanelOnly();
  }
}

function openRegenConfirm(kind) {
  openConfirm({
    title: kind === 'paper' ? '重新生成考试卷' : '重新生成答题卡',
    bodyHtml: `<div class="exam-hint">旧产物会移入历史目录保留（最多 3 份），新产物替换当前文件。</div>`,
    confirmLabel: '重新生成',
    onConfirm: async () => { await startArtifact(kind, true); }
  });
}

async function downloadArtifact(url, name) {
  try {
    const res = await request(url);
    const blob = await res.blob();
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = name || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  } catch (error) {
    toast(`下载失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- ③ keys ---------- */

async function startSolve(ids) {
  if (S.ui.busy['solve']) return;
  S.ui.busy['solve'] = true;
  renderPanelOnly();
  try {
    const body = { by: getBy() };
    if (Array.isArray(ids) && ids.length) body.ids = ids;
    const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/solve`, { method: 'POST', body });
    S.ui.busy['solve'] = false;
    S.ui.modelMissing = false;
    const jobId = data.jobId;
    S.activeJobs.keysSolve = jobId;
    S.jobs[jobId] = { id: jobId, status: 'running', stage: '解析中', percent: 0, done: 0, total: Array.isArray(data.queued) ? data.queued.length : 0, failed: 0 };
    toast(`开始解析 ${data.queued?.length ?? 0} 题${data.skipped?.length ? `（跳过 ${data.skipped.length} 题）` : ''}`, 'info');
    renderPanelOnly();
    const refreshTimer = setInterval(async () => {
      if (S.ui.modal || document.hidden) return;
      if (S.view !== 'exam' || S.stage !== 'keys') return;
      try { await loadKeys(); renderPanelOnly(); } catch { /* ignore */ }
    }, 2000);
    startJobPoll('keys-solve', jobId, async (job) => {
      clearInterval(refreshTimer);
      if (S.activeJobs.keysSolve === jobId) delete S.activeJobs.keysSolve;
      if (job.status === 'done') toast('批量解析完成', 'ok');
      else if (job.status === 'cancelled') toast('已取消解析（已产出保留）', 'info');
      else toast(`解析任务失败：${job.error || '未知错误'}`, 'bad');
      await loadDetail({ syncForm: false });
      await loadKeys();
      render();
    });
  } catch (error) {
    S.ui.busy['solve'] = false;
    if (error.code === 'no-model-key') { S.ui.modelMissing = true; toast('未配置外部模型：去设置添加 provider', 'bad'); }
    else toast(`解析失败：${errorMessage(error)}`, 'bad');
    renderPanelOnly();
  }
}

async function freezeRow(bankId) {
  const row = (S.keys?.rows || []).find((r) => r.bankId === bankId);
  try {
    await examApi(`/${encodeURIComponent(S.examId)}/keys/${encodeURIComponent(bankId)}/freeze`, { method: 'POST', body: { by: getBy() } });
    toast(`第 ${row?.no ?? ''} 题答案已冻结`, 'ok');
    await loadKeys();
    await loadDetail({ syncForm: false });
    renderPanelOnly();
  } catch (error) {
    toast(`冻结失败：${errorMessage(error)}`, 'bad');
  }
}

async function freezeAll() {
  if (S.ui.busy['freeze-all']) return;
  const rows = (S.keys?.rows || []).filter((row) => row.state === 'draft' && !row.frozen);
  if (!rows.length) { toast('没有可冻结的草稿', 'info'); return; }
  S.ui.busy['freeze-all'] = true;
  let done = 0;
  for (const row of rows) {
    S.ui.freezeProgress = `${done}/${rows.length}`;
    renderPanelOnly();
    try {
      await examApi(`/${encodeURIComponent(S.examId)}/keys/${encodeURIComponent(row.bankId)}/freeze`, { method: 'POST', body: { by: getBy() } });
      done += 1;
    } catch (error) {
      S.ui.busy['freeze-all'] = false;
      S.ui.freezeProgress = '';
      toast(`第 ${row.no} 题冻结失败：${errorMessage(error)}`, 'bad');
      await loadKeys().catch(() => {});
      renderPanelOnly();
      const tr = document.querySelector(`[data-key-row="${row.bankId}"]`);
      if (tr) tr.classList.add('is-warn');
      return;
    }
  }
  S.ui.busy['freeze-all'] = false;
  S.ui.freezeProgress = '';
  toast(`已冻结 ${done} 题`, 'ok');
  await loadKeys();
  await loadDetail({ syncForm: false });
  renderPanelOnly();
}

function openResplitConfirm(bankId) {
  const row = (S.keys?.rows || []).find((r) => r.bankId === bankId);
  const draftStats = row?.draftStats || {};
  openConfirm({
    title: '按已有求解重拆',
    bodyHtml: `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">将按已有 solution.json 重新拆分题目与小问（不动求解文件与冻结版本，不改题库）。</div></div>
      <div class="exam-hint">第 ${esc(row?.no ?? '')} 题当前草稿 ${esc(draftStats.subs ?? '?')} 问 · ${esc(draftStats.lines ?? '?')} 行 · ${esc(draftStats.points ?? '?')} 点；当前草稿会先备份到 backups/ 再覆盖。</div>`,
    confirmLabel: '重新拆行',
    onConfirm: async () => {
      const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/${encodeURIComponent(bankId)}/resplit`, { method: 'POST', body: { by: getBy() } });
      resplitToast(data);
      await loadKeys();
      await loadDetail({ syncForm: false });
      renderPanelOnly();
    }
  });
}

function resplitToast(data) {
  const hard = Array.isArray(data?.structural) ? data.structural : [];
  const msg = `重拆完成：${data?.subs ?? '?'} 问 / ${data?.lines ?? '?'} 行 / ${data?.points ?? '?'} 点`;
  if (hard.length) toast(`${msg}（仍有结构问题：${hard[0]}）`, 'warn');
  else toast(msg, 'ok');
}

async function resplitFromEditor(bankId) {
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/${encodeURIComponent(bankId)}/resplit`, { method: 'POST', body: { by: getBy() } });
    resplitToast(data);
    await loadKeys();
    await loadDetail({ syncForm: false });
    renderPanelOnly();
    const m = S.ui.modal;
    if (m?.type === 'editor' && m.bankId === bankId) {
      const base = m.baseUrl || String(m.url || '').split(/[?&]open=/)[0];
      if (base) {
        const nextUrl = `${base}${base.includes('?') ? '&' : '?'}open=${encodeURIComponent(bankId)}&_r=${Date.now()}`;
        m.url = nextUrl;
        const frame = modalRoot?.querySelector('iframe.exam-editor-frame');
        if (frame) frame.src = nextUrl;
      }
    }
  } catch (error) {
    toast(`重拆失败：${errorMessage(error)}`, 'bad');
  }
}

function onEditorMessage(event) {
  const data = event.data;
  if (!data || data.source !== 'gua-scoring-key') return;
  if (!viewRoot || viewRoot.hidden) return;
  if (data.type === 'frozen') {
    void loadKeys().then(() => loadDetail({ syncForm: false })).then(() => renderPanelOnly()).catch(() => {});
    return;
  }
  if (data.type === 'resplit' && typeof data.bankId === 'string' && data.bankId) {
    const m = S.ui.modal;
    if (m?.type !== 'editor' || m.bankId !== data.bankId) return;
    void resplitFromEditor(data.bankId);
  }
}

function openLockModal() {
  const counts = S.keys?.counts || { total: 0, frozen: 0 };
  const versions = (S.keys?.rows || []).map((row) => Number(row.version) || 1);
  const maxVersion = versions.length ? Math.max(...versions) : 1;
  openConfirm({
    title: '锁定本场答案',
    bodyHtml: `<div class="alert alert--info"><span class="alert__icon">i</span><div class="alert__body">${counts.total} 题 · 版本 v${maxVersion}（共 ${versions.length} 个冻结版本）· sha256 校验通过</div></div>
      <div class="exam-hint">锁定后答案基准不可修改；如需修改请先申请解锁（上传答题卡后需先删除全部扫描）。</div>`,
    confirmLabel: '锁定',
    byField: true,
    by: getBy(),
    onConfirm: async (m) => {
      try {
        const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/lock`, { method: 'POST', body: { by: getBy() } });
        applyExamPatch(data);
        toast('答案已锁定', 'ok');
        await loadDetail({ syncForm: false });
        await loadKeys();
        render();
        void loadList();
      } catch (error) {
        if (error.code === 'keys-unfrozen' || error.code === 'key-answer-missing') {
          const list = error.details?.unfrozen || error.details?.bankIds || [];
          m.error = `${errorMessage(error)}${list.length ? `：${list.join('、')}` : ''}`;
          throw error;
        }
        throw error;
      }
    }
  });
}

function openUnlockModal() {
  const m = { type: 'confirm', title: '申请解锁', confirmLabel: '确认解锁', danger: true, byField: true, by: getBy(), reason: '', busy: false, error: '' };
  m.bodyHtml = () => `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">解锁不会删除已有解析/冻结记录，但需重新锁定后才能上传答题卡。</div></div>
    <label class="exam-field"><span class="exam-field__label">解锁原因 <em>*</em>（1–200 字）<span class="exam-count" data-count-for="modal.reason">${String(m.reason || '').length}/200</span></span>
      <textarea class="exam-textarea" maxlength="200" data-bind="modal.reason" data-autofocus placeholder="例如：第 3 题答案需更正">${esc(m.reason || '')}</textarea>
    </label>`;
  m.onConfirm = async (mm) => {
    const reason = String(mm.reason || '').trim();
    if (!reason || reason.length > 200) throw new ExamError(400, 'bad-request', '请填写 1–200 字解锁原因');
    const data = await examApi(`/${encodeURIComponent(S.examId)}/keys/unlock`, { method: 'POST', body: { by: getBy(), reason } });
    applyExamPatch(data);
    toast('已解锁，请重新冻结并锁定答案', 'ok');
    await loadDetail({ syncForm: false });
    await loadKeys();
    render();
    void loadList();
  };
  openModal(m);
}

/* ---------- ④ scans ---------- */

function handleUploadFile(file) {
  if (!file) return;
  const derived = S.detail.derived;
  if (!(derived.gates?.scans?.ok === true) || S.detail.derived.status === 'graded') { toast('当前状态不可上传答题卡', 'warn'); return; }
  if (S.scans.runtime?.ready !== true) { toast('扫描运行环境未就绪', 'warn'); return; }
  if (!/\.pdf$/i.test(file.name)) { toast('仅支持 PDF 文件', 'bad'); return; }
  if (file.size > 100 * 1024 * 1024) { toast('文件超过 100MB 上限', 'bad'); return; }
  if (S.scans.upload?.status === 'uploading') return;
  const upload = { status: 'uploading', filename: file.name, sent: 0, total: file.size, error: '' };
  S.scans.upload = upload;
  renderPanelOnly();
  const xhr = new XMLHttpRequest();
  const url = `${EXAM_BASE}/${encodeURIComponent(S.examId)}/scans${qs({ by: getBy(), filename: file.name, layout: 'per-question' })}`;
  xhr.open('POST', url, true);
  xhr.setRequestHeader('content-type', 'application/pdf');
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    upload.sent = event.loaded;
    const bar = document.querySelector('[data-upload-bar] > i');
    if (bar) bar.style.width = `${Math.round((event.loaded / Math.max(1, event.total)) * 100)}%`;
  };
  xhr.onload = () => {
    let data = null;
    try { data = JSON.parse(xhr.responseText); } catch { data = null; }
    if (xhr.status === 202 && data?.ok) {
      upload.status = 'done';
      S.scans.showUpload = false;
      S.scans.scanId = data.scan.scanId;
      toast('已上传，开始检测版面…', 'ok');
      startScanPoll(data.scan.scanId);
      void loadScans().then(() => { renderPanelOnly(); });
      return;
    }
    upload.status = 'failed';
    upload.error = data?.message || data?.error || `上传失败（${xhr.status}）`;
    toast(`上传失败：${upload.error}`, 'bad');
    renderPanelOnly();
  };
  xhr.onerror = () => {
    upload.status = 'failed';
    upload.error = '网络错误';
    toast('上传失败：网络错误', 'bad');
    renderPanelOnly();
  };
  xhr.send(file);
}

function startScanPoll(scanId) {
  stopPoll('scan-poll');
  const entry = { timer: null, tries: 0, alive: true };
  polls.set('scan-poll', entry);
  const tick = async () => {
    if (!entry.alive || polls.get('scan-poll') !== entry) return;
    if (document.hidden) { entry.timer = setTimeout(tick, POLL_MS); return; }
    try {
      const data = await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}`);
      const scan = data.scan;
      const idx = S.scans.list.findIndex((item) => item.scanId === scanId);
      if (idx >= 0) S.scans.list[idx] = { ...S.scans.list[idx], ...scan };
      if (scan.status !== 'running') {
        entry.alive = false;
        stopPoll('scan-poll');
        S.scans.upload = null;
        if (scan.status === 'done') toast(`检测完成 · ${Number(scan.pages) || 0} 页 · ${Number(scan.cards) || 0} 卡 · ${Number(scan.students) || 0} 名学生 · ${Number(scan.warnings) || 0} 个警告页`, 'ok');
        else if (scan.status === 'failed') toast(`检测失败：${scan.error || '未知错误'}`, 'bad');
        else toast('检测已取消', 'info');
        await loadDetail({ syncForm: false });
        await loadScans();
        if (scan.status === 'done' && S.scans.scanId === scanId) await loadManifest(scanId);
        render();
        return;
      }
      if (S.view === 'exam' && S.stage === 'scans' && !S.ui.modal) renderPanelOnly();
    } catch (error) {
      if (error?.name === 'AbortError') return;
      entry.tries += 1;
      entry.timer = setTimeout(tick, entry.tries >= 3 ? 5000 : entry.tries === 2 ? 3000 : 2000);
      return;
    }
    if (entry.alive && polls.get('scan-poll') === entry) entry.timer = setTimeout(tick, POLL_MS);
  };
  entry.timer = setTimeout(tick, 300);
}

async function cancelScan(scanId) {
  try {
    await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}/cancel`, { method: 'POST', body: { by: getBy() } });
    toast('已取消检测', 'info');
    stopPoll('scan-poll');
    S.scans.upload = null;
    await loadScans();
    await loadDetail({ syncForm: false });
    render();
  } catch (error) {
    toast(`取消失败：${errorMessage(error)}`, 'bad');
  }
}

function selectScan(scanId) {
  S.scans.scanId = scanId;
  S.scans.tab = 'pages';
  S.scans.pageIdx = 0;
  S.scans.zoom = 1;
  S.scans.rot = 0;
  S.scans.mappingEdits = {};
  S.scans.absentTouched = false;
  renderPanelOnly();
  if (S.scans.manifestScanId !== scanId) {
    void loadManifest(scanId).then(() => renderPanelOnly());
  }
}

async function saveStudents(scanId) {
  const mapping = {};
  for (const [groupId, value] of Object.entries(S.scans.mappingEdits)) {
    mapping[groupId] = value === '' || value === null || value === undefined ? null : String(value).trim();
  }
  const body = { by: getBy(), mapping };
  if (S.scans.absentTouched) body.absent = Array.from(S.scans.absent);
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}/students`, { method: 'PUT', body });
    S.scans.mappingEdits = {};
    S.scans.absentTouched = false;
    toast('学生核对已保存', 'ok');
    await loadScans();
    await loadDetail({ syncForm: false });
    await loadManifest(scanId);
    render();
  } catch (error) {
    toast(`保存失败：${errorMessage(error)}`, 'bad');
  }
}

async function installRuntime() {
  try {
    S.scans.runtime = { ready: false, status: 'running', log: '正在准备扫描运行环境…' };
    renderPanelOnly();
    await v2Api('/judge/scans/runtime', { method: 'POST', body: {} });
    const poll = async () => {
      try {
        const data = await v2Api('/judge/scans/runtime');
        S.scans.runtime = data.runtime || null;
        if (S.scans.runtime?.status === 'running') {
          S.scans.runtimePoll = setTimeout(poll, 2000);
          if (S.view === 'exam' && S.stage === 'scans') renderPanelOnly();
        } else {
          S.scans.runtimePoll = null;
          if (S.view === 'exam' && S.stage === 'scans') renderPanelOnly();
        }
      } catch {
        S.scans.runtimePoll = null;
      }
    };
    S.scans.runtimePoll = setTimeout(poll, 600);
  } catch (error) {
    toast(`准备扫描环境失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- ⑤ grading ---------- */

async function runObjective() {
  if (S.ui.busy['run-objective']) return;
  S.ui.busy['run-objective'] = true;
  renderPanelOnly();
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/grade/objective`, { method: 'POST', body: { by: getBy() } });
    S.ui.busy['run-objective'] = false;
    if (data.reused) {
      toast(`客观题已复用已有判定（${Number(data.summary?.done) || 0}/${Number(data.summary?.total) || 0}）`, 'ok');
      await refreshAll();
      return;
    }
    const jobId = data.jobId;
    S.activeJobs.gradeObjective = jobId;
    S.jobs[jobId] = { id: jobId, status: 'running', stage: '客观题判分中', percent: 0 };
    await loadDetail({ syncForm: false });
    render();
    startJobPoll('grade-objective', jobId, async (job) => {
      if (S.activeJobs.gradeObjective === jobId) delete S.activeJobs.gradeObjective;
      if (job.status === 'done') toast('客观题判分完成', 'ok');
      else if (job.status === 'cancelled') toast('已取消客观题判分', 'info');
      else toast(`客观题判分失败：${job.error || '未知错误'}`, 'bad');
      await loadDetail({ syncForm: false });
      await Promise.all([loadGrade(), loadResults()]);
      render();
    });
  } catch (error) {
    S.ui.busy['run-objective'] = false;
    if (error.code === 'no-model-key') { S.ui.modelMissing = true; toast('未配置外部模型：去设置添加 provider', 'bad'); }
    else if (error.code === 'nothing-to-grade') toast('没有需要判分的客观题', 'info');
    else toast(`判分失败：${errorMessage(error)}`, 'bad');
    renderPanelOnly();
  }
}

async function runAi() {
  if (S.ui.busy['run-ai']) return;
  S.ui.busy['run-ai'] = true;
  renderPanelOnly();
  try {
    const body = { by: getBy(), workers: Number(S.grading.workers) || 3, thinking: S.grading.thinking ? 'enabled' : 'disabled' };
    const data = await examApi(`/${encodeURIComponent(S.examId)}/grade/ai`, { method: 'POST', body });
    S.ui.busy['run-ai'] = false;
    const jobId = data.jobId;
    S.activeJobs.gradeAi = jobId;
    S.jobs[jobId] = { id: jobId, status: 'running', stage: 'AI 判分中', percent: 0 };
    await loadDetail({ syncForm: false });
    render();
    startJobPoll('grade-ai', jobId, async (job) => {
      if (S.activeJobs.gradeAi === jobId) delete S.activeJobs.gradeAi;
      if (job.status === 'done') toast('AI 判分完成', 'ok');
      else if (job.status === 'cancelled') toast('已取消 AI 判分（已产出保留）', 'info');
      else toast(`AI 判分失败：${job.error || '未知错误'}`, 'bad');
      await loadDetail({ syncForm: false });
      await Promise.all([loadGrade(), loadResults(), loadEstimate()]);
      if (S.grading.tab === 'manual') await loadQueue();
      render();
    });
  } catch (error) {
    S.ui.busy['run-ai'] = false;
    if (error.code === 'no-model-key') toast('未配置外部模型：去设置添加 provider', 'bad');
    else if (error.code === 'nothing-to-grade') toast('没有待判的主观题', 'info');
    else toast(`AI 判分失败：${errorMessage(error)}`, 'bad');
    renderPanelOnly();
  }
}

function manualScoreValid(raw, max) {
  const text = String(raw ?? '').trim();
  if (text === '' || !/^\d+(\.\d+)?$/.test(text)) return { ok: false, message: '请输入 0–' + max + ' 的数字（0.5 步进）' };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > max) return { ok: false, message: `分数需在 0–${max} 之间` };
  if (Math.abs(value * 2 - Math.round(value * 2)) > 1e-9) return { ok: false, message: '分数需为 0.5 的倍数' };
  return { ok: true, value };
}

async function saveManual(options = {}) {
  const item = currentQueueItem();
  if (!item) return;
  const max = Number(item.max) || 0;
  const check = manualScoreValid(S.queue.scoreDraft, max);
  const errEl = $('#exam-manual-err');
  if (!check.ok) {
    if (errEl) errEl.textContent = check.message;
    toast(check.message, 'bad');
    return;
  }
  if (errEl) errEl.textContent = '';
  if (S.ui.busy['manual-save']) return;
  S.ui.busy['manual-save'] = true;
  renderPanelOnly();
  try {
    await examApi(`/${encodeURIComponent(S.examId)}/manual`, { method: 'POST', body: { by: getBy(), scanId: item.scanId, groupId: item.groupId, bankId: item.bankId, score: check.value, comment: String(S.queue.commentDraft || '').slice(0, 200) } });
    S.ui.busy['manual-save'] = false;
    toast('已保存', 'ok');
    await loadDetail({ syncForm: false });
    await Promise.all([loadResults(), loadGrade(), loadQueue()]);
    if (options.next) {
      if (S.queue.items.length) S.queue.idx = Math.min(S.queue.idx + 1, S.queue.items.length - 1);
      syncQueueDrafts();
    } else {
      syncQueueDrafts();
    }
    render();
  } catch (error) {
    S.ui.busy['manual-save'] = false;
    toast(`保存失败：${errorMessage(error)}`, 'bad');
    renderPanelOnly();
  }
}

async function revokeManual() {
  const item = currentQueueItem();
  if (!item) return;
  try {
    await examApi(`/${encodeURIComponent(S.examId)}/manual`, { method: 'POST', body: { by: getBy(), scanId: item.scanId, groupId: item.groupId, bankId: item.bankId, score: null } });
    toast('已撤销人工判定', 'ok');
    await loadDetail({ syncForm: false });
    await Promise.all([loadResults(), loadGrade(), loadQueue()]);
    render();
  } catch (error) {
    toast(`撤销失败：${errorMessage(error)}`, 'bad');
  }
}

function openBatchModal() {
  const items = sortedQueueItems().filter((it) => it.aiScore !== null && it.aiScore !== undefined && !it.manual);
  if (!items.length) { toast('没有可批量确认的项', 'info'); return; }
  const payload = items.map((it) => ({ scanId: it.scanId, groupId: it.groupId, bankId: it.bankId, score: Number(it.aiScore), comment: '确认 AI 建议分' }));
  openModal({ type: 'batch', items, payload, by: getBy(), busy: false, error: '' });
}

async function confirmBatch(m) {
  if (m.busy) return;
  if (!setBy(m.by)) { m.error = '请填写署名'; renderModal(); return; }
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    const data = await examApi(`/${encodeURIComponent(S.examId)}/manual/batch`, { method: 'POST', body: { by: getBy(), items: m.payload } });
    S.ui.modal = null;
    renderModal();
    toast(`已批量确认 ${data.updated?.length ?? 0} 份${data.skipped?.length ? `（跳过 ${data.skipped.length} 份）` : ''}`, 'ok');
    await loadDetail({ syncForm: false });
    await Promise.all([loadResults(), loadGrade(), loadQueue()]);
    render();
  } catch (error) {
    m.busy = false;
    m.error = errorMessage(error);
    renderModal();
  }
}

/* ---------- ⑥ results / 导出 ---------- */

async function exportFile(format, layout) {
  if (!S.detail) return;
  const gates = S.results?.gates || S.detail.derived.gates || {};
  if (gates.export?.ok !== true) {
    toast(`暂不可导出：${gates.export?.reason || '判分未完成'}`, 'warn');
    return;
  }
  const url = `${EXAM_BASE}/${encodeURIComponent(S.examId)}/score-sheet/export${qs({ format, layout: format === 'csv' ? layout : undefined })}`;
  try {
    const res = await request(url);
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const match = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    let name = match ? decodeURIComponent(match[1]) : `${S.detail.exam.title}-成绩表.${format}`;
    if (!/\.(csv|xlsx)$/i.test(name)) name += `.${format}`;
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    S.resultsUi.exportMenu = false;
    renderPanelOnly();
    toast('已开始下载', 'ok');
  } catch (error) {
    S.resultsUi.exportMenu = false;
    renderPanelOnly();
    toast(`导出失败：${errorMessage(error)}`, 'bad');
  }
}

async function openCellModal(studentKey, bankId) {
  const { item } = findStudentItem(studentKey, bankId);
  const m = { type: 'cell', studentKey, bankId, score: item?.manual?.score ?? item?.score ?? '', comment: item?.manual?.comment || '', cellImg: '', busy: false, error: '' };
  openModal(m);
  if (item?.scanId && item?.groupId) {
    try {
      const manifest = S.queue.manifests[item.scanId] || await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(item.scanId)}/manifest`);
      S.queue.manifests[item.scanId] = manifest;
      const cell = cellImgMap(manifest).get(item.groupId);
      if (cell && S.ui.modal === m) {
        m.cellImg = scanImageUrl(item.scanId, 'cells', String(cell).split('/').pop());
        renderModal();
      }
    } catch { /* 图片不可用不影响改分 */ }
  }
}

async function saveCellScore() {
  const m = S.ui.modal;
  if (!m || m.type !== 'cell' || m.busy) return;
  const { item } = findStudentItem(m.studentKey, m.bankId);
  if (!item) return;
  const check = manualScoreValid(m.score, Number(item.max) || 0);
  if (!check.ok) { m.error = check.message; renderModal(); return; }
  m.busy = true;
  m.error = '';
  renderModal();
  try {
    await examApi(`/${encodeURIComponent(S.examId)}/manual`, { method: 'POST', body: { by: getBy(), scanId: item.scanId, groupId: item.groupId, bankId: item.bankId, score: check.value, comment: String(m.comment || '').slice(0, 200) } });
    S.ui.modal = null;
    renderModal();
    toast('已保存改分', 'ok');
    await loadDetail({ syncForm: false });
    await Promise.all([loadResults(), loadGrade().catch(() => {}), S.grading.tab === 'manual' ? loadQueue().catch(() => {}) : Promise.resolve()]);
    render();
  } catch (error) {
    m.busy = false;
    m.error = errorMessage(error);
    renderModal();
  }
}

/* ---------- 删除考试 / 删除扫描 / 清除判分 ---------- */

function openDeleteExamModal() {
  const exam = S.detail.exam;
  const status = S.detail.derived.status;
  const needConfirm = ['paperReady', 'keysLocked', 'scanReady', 'graded', 'published', 'archived'].includes(status);
  const needForce = ['published', 'archived'].includes(status);
  const m = {
    type: 'confirm', title: '删除考试', confirmLabel: '删除', danger: true, wide: false, busy: false, error: '',
    requireText: needConfirm ? exam.title : '', typed: '', force: needForce
  };
  m.bodyHtml = () => `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">将把整场考试（含扫描、判分、产物）备份到回收目录后删除。${needForce ? '已发布/已归档的考试删除需确认强制删除。' : ''}</div></div>
    ${needConfirm ? `<div class="exam-hint">请输入考试标题 <b class="exam-mono">${esc(exam.title)}</b> 以确认。</div>` : ''}`;
  m.onConfirm = async () => {
    const query = { by: getBy(), confirm: exam.title };
    if (needForce) query.force = '1';
    await examApi(`/${encodeURIComponent(S.examId)}`, { method: 'DELETE', query });
    toast('考试已删除', 'ok');
    S.ui.modal = null;
    renderModal();
    stopPolls();
    S.view = 'list';
    S.examId = '';
    S.detail = null;
    window.location.hash = '#/exams';
    render();
    void loadList({ force: true });
  };
  openModal(m);
}

function openDeleteScanModal(scanId) {
  const scan = S.scans.list.find((item) => item.scanId === scanId);
  if (!scan) return;
  openConfirm({
    title: '删除扫描',
    bodyHtml: `<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">删除后该扫描的页面、卡片与学生映射一并移除（先备份 meta.json）。</div></div>
      <div class="exam-hint">请输入文件名 <b class="exam-mono">${esc(scan.filename || '')}</b> 以确认。</div>`,
    confirmLabel: '删除',
    danger: true,
    requireText: scan.filename || '',
    onConfirm: async () => {
      await examApi(`/${encodeURIComponent(S.examId)}/scans/${encodeURIComponent(scanId)}`, { method: 'DELETE', query: { by: getBy(), confirm: scan.filename || '' } });
      toast('扫描已删除', 'ok');
      S.scans.mappingEdits = {};
      await loadDetail({ syncForm: false });
      await loadScans();
      if (S.scans.scanId && S.scans.scanId !== scanId) await loadManifest(S.scans.scanId);
      else { S.scans.manifest = null; S.scans.manifestScanId = ''; }
      render();
      void loadList();
    }
  });
}

function openClearGradingModal() {
  const exam = S.detail.exam;
  openConfirm({
    title: '清除判分结果',
    bodyHtml: `<div class="alert alert--bad"><span class="alert__icon">!</span><div class="alert__body">将删除本场全部判定 / 客观题得分 / 人工改判（扫描与答案保留，先自动备份到 backups/&lt;时间戳&gt;-reset-grading/）。</div></div>
      <div class="exam-hint">请输入考试标题 <b class="exam-mono">${esc(exam.title)}</b> 以确认。</div>`,
    confirmLabel: '确认清除',
    danger: true,
    requireText: exam.title,
    onConfirm: async () => {
      const data = await examApi(`/${encodeURIComponent(S.examId)}/grading`, { method: 'DELETE', body: { by: getBy(), confirm: exam.title } });
      applyExamPatch(data);
      toast('判分结果已清除（已备份）', 'ok');
      S.queue.items = [];
      S.results = null;
      S.grade = null;
      await loadDetail({ syncForm: false });
      await loadScans();
      render();
      void loadList();
    }
  });
}

/* ========================================================================== *
 * 事件绑定
 * ========================================================================== */

function updateScoreRow(bankId) {
  const input = document.querySelector(`[data-score="${CSS.escape(bankId)}"]`);
  const errEl = document.querySelector(`[data-score-err="${CSS.escape(bankId)}"]`);
  const raw = input ? input.value : S.setupUi.scores[bankId];
  const valid = Number.isFinite(parseScoreValue(raw));
  if (input) input.classList.toggle('is-invalid', !valid);
  if (errEl) errEl.textContent = valid ? '' : '请输入 0.5 的倍数（0.5–100）';
  const total = $('#exam-score-total');
  if (total) total.innerHTML = scoreTotalHtml();
  const foot = $('#exam-foot');
  if (foot) foot.outerHTML = footHtml();
}

function syncModalConfirmState() {
  const m = S.ui.modal;
  if (!m) return;
  const btn = modalRoot?.querySelector('[data-modal-confirm]');
  if (!btn) return;
  if (m.type === 'confirm') {
    const typedOk = !m.requireText || String(m.typed || '').trim() === m.requireText;
    const byOk = !m.byField || String(m.by ?? '').trim().length > 0;
    btn.disabled = !typedOk || !byOk || Boolean(m.busy);
  } else if (m.type === 'new-exam') {
    btn.disabled = !String(m.title || '').trim() || Boolean(m.busy);
  } else if (m.type === 'batch') {
    btn.disabled = !String(m.by || '').trim() || Boolean(m.busy);
  } else if (m.type === 'backfill') {
    const count = (m.rows || []).filter((row) => row.action === 'update').length;
    const titleOk = !m.includeHuman || String(m.typed || '').trim() === (S.detail?.exam?.title || '');
    btn.disabled = !count || Boolean(m.loading) || Boolean(m.busy) || !titleOk;
  }
}

function bindInputs() {
  const view = viewRoot;
  // 弹窗挂在 body（脱离 .view 的 transform 包含块），事件委托需同时覆盖 modalRoot
  const on = (type, handler) => {
    view.addEventListener(type, handler);
    if (modalRoot && modalRoot !== view) modalRoot.addEventListener(type, handler);
  };
  on('input', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (el.dataset.bind) {
      const [group, key] = el.dataset.bind.split('.');
      if (group === 'setup') S.setupUi[key] = el.value;
      else if (group === 'modal' && S.ui.modal) {
        S.ui.modal[key] = el.value;
        if (key === 'q') {
          clearTimeout(S.ui.modal._timer);
          S.ui.modal._timer = setTimeout(() => { if (S.ui.modal?.type === 'picker') { S.ui.modal.page = 1; void loadPicker(); } }, 250);
        }
        if (key === 'name') {
          const btn = modalRoot?.querySelector('[data-act="picker-confirm"]');
          if (btn) btn.disabled = !(String(S.ui.modal.name || '').trim() && S.ui.modal.selected.length);
        }
      } else if (group === 'list') {
        S.list.q = el.value;
        clearTimeout(S.list._timer);
        S.list._timer = setTimeout(() => { void loadList({ force: true }); }, 250);
      } else if (group === 'sideQuery') {
        S.sideQuery = el.value;
        renderSideOnly();
      } else if (group === 'queue') {
        S.queue[key] = el.value;
      } else if (group === 'grading') {
        S.grading[key] = key === 'workers' ? Number(el.value) : el.value;
      } else if (group === 'resultsUi') {
        S.resultsUi[key] = el.value;
        if (key === 'rawStudent') renderPanelOnly();
      } else if (group === 'ui') {
        S.ui[key] = el.value;
      }
    } else if (el.dataset.score !== undefined) {
      S.setupUi.scores[el.dataset.score] = el.value;
      updateScoreRow(el.dataset.score);
    } else if (el.dataset.batchValue !== undefined) {
      S.setupUi.batchValues[el.dataset.batchValue] = el.value;
    }
    if (el.dataset.countFor) {
      const target = document.querySelector(`[data-count-for="${el.dataset.countFor}"]`);
      if (target) target.textContent = `${el.value.length}/200`;
    }
    if (el.dataset.bind && el.dataset.bind.startsWith('modal.')) syncModalConfirmState();
  });

  on('change', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (el.dataset.check) {
      const [group, key] = el.dataset.check.split('.');
      const value = el instanceof HTMLInputElement ? el.checked : false;
      if (group === 'modal' && S.ui.modal) {
        S.ui.modal[key] = value;
        if (S.ui.modal.type === 'backfill' && key === 'includeHuman') { void reloadBackfillDry(S.ui.modal); }
        else renderModal();
      } else if (group === 'grading') {
        S.grading[key] = value;
      } else if (group === 'ui') {
        S.ui[key] = value;
      } else if (group === 'artifactsUi') {
        S.artifactsUi[key] = value;
        if (key === 'showAnswers') S.artifactsUi.answerOverrides = new Map();
        renderPanelOnly();
      } else if (group === 'setup') {
        S.setupUi[key] = value;
      }
      return;
    }
    if (el.dataset.qtype !== undefined) {
      S.setupUi.types[el.dataset.qtype] = el.value;
      updateTypeRow(el.dataset.qtype);
      return;
    }
    if (el.dataset.bind) {
      const [group, key] = el.dataset.bind.split('.');
      if (el instanceof HTMLSelectElement) {
        if (group === 'setup') {
          S.setupUi[key] = el.value;
          if (['examAt', 'durationMin', 'classId', 'note'].includes(key)) void patchBasic();
        } else if (group === 'grading') {
          S.grading[key] = key === 'workers' ? Number(el.value) : el.value;
        } else if (group === 'resultsUi') {
          S.resultsUi[key] = el.value;
          renderPanelOnly();
        } else if (group === 'modal' && S.ui.modal) {
          S.ui.modal[key] = el.value;
        }
      }
      return;
    }
    if (el.dataset.act && ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) {
      void dispatchAction(el, event);
    }
  });

  on('focusout', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (el.dataset.bind === 'setup.title' || el.dataset.bind === 'setup.examAt' || el.dataset.bind === 'setup.durationMin' || el.dataset.bind === 'setup.classId' || el.dataset.bind === 'setup.note') {
      void patchBasic();
    }
  });

  on('click', (event) => {
    const el = event.target instanceof HTMLElement ? event.target.closest('[data-act]') : null;
    if (!el) return;
    if (['INPUT', 'SELECT', 'TEXTAREA', 'OPTION'].includes(el.tagName)) return;
    if (el instanceof HTMLAnchorElement) return;
    event.preventDefault();
    void dispatchAction(el, event);
  });

  on('keydown', (event) => {
    const el = event.target;
    if (el instanceof HTMLElement && el.dataset.act === 'upload-click' && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      void dispatchAction(el, event);
      return;
    }
    if (el instanceof HTMLInputElement && el.type === 'number' && (event.key === 'Enter')) {
      if (el.dataset.bind === 'queue.scoreDraft') { event.preventDefault(); void saveManual({ next: false }); }
      else if (el.dataset.bind === 'modal.score') { event.preventDefault(); void saveCellScore(); }
    }
  });

  // 卷卡页右栏题卡：点击单卡切换该题答案/解析显隐（与精品卷详情同构，不动全局开关）
  view.addEventListener('click', (event) => {
    if (S.stage !== 'artifacts') return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target || target.closest('[data-act]') || target.closest('a')) return;
    const card = target.closest('.exam-paper-detail .q-card[data-id]');
    if (!card) return;
    const ui = S.artifactsUi;
    const id = card.dataset.id;
    const visible = ui.answerOverrides.has(id) ? Boolean(ui.answerOverrides.get(id)) : ui.showAnswers === true;
    const next = !visible;
    ui.answerOverrides.set(id, next);
    card.querySelectorAll('.q-ans-on').forEach((node) => { node.hidden = !next; });
    card.querySelectorAll('.q-ans-off').forEach((node) => { node.hidden = next; });
  });

  // 拖拽上传
  view.addEventListener('dragover', (event) => {
    const drop = event.target instanceof HTMLElement ? event.target.closest('.exam-drop') : null;
    if (!drop) return;
    event.preventDefault();
    if (!drop.classList.contains('is-disabled')) drop.classList.add('is-drag');
  });
  view.addEventListener('dragleave', (event) => {
    const drop = event.target instanceof HTMLElement ? event.target.closest('.exam-drop') : null;
    if (drop) drop.classList.remove('is-drag');
  });
  view.addEventListener('drop', (event) => {
    const drop = event.target instanceof HTMLElement ? event.target.closest('.exam-drop') : null;
    if (!drop) return;
    event.preventDefault();
    drop.classList.remove('is-drag');
    if (drop.classList.contains('is-disabled')) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) handleUploadFile(file);
  });
}

const ACTIONS = {
  /* 列表 */
  'list-filter': (el) => { S.list.filter = el.dataset.filter || 'all'; S.list.loaded = false; render(); void loadList({ force: true }); },
  'list-refresh': () => { void loadList({ force: true }); },
  'list-clear': () => { S.list.filter = 'all'; S.list.q = ''; S.list.loaded = false; render(); void loadList({ force: true }); },
  'new-exam': () => openNewExamModal(),
  'open-exam': (el) => { void openExam(el.dataset.id, ''); },

  /* 壳 */
  'switch-stage': (el) => {
    const stage = el.dataset.stage;
    if (!STAGES.some((s) => s.id === stage)) return;
    const unlock = stageUnlock(stage);
    if (!unlock.ok) { toast(unlock.reason || '当前阶段尚不可进入', 'warn'); return; }
    if (stage === S.stage) return;
    S.stage = stage;
    syncHash();
    render();
    void ensureStageData(S._token);
  },
  'refresh-detail': () => { void refreshAll({ syncForm: S.stage === 'setup' && !S.ui.busy['save-config'] }); },
  'toggle-more': () => { S.ui.moreOpen = !S.ui.moreOpen; renderPanelOnly(); },
  'change-by': () => {
    S.ui.moreOpen = false;
    openConfirm({
      title: '修改署名', bodyHtml: '<div class="exam-hint">后续写操作都会带上该署名（1–30 字）。</div>',
      confirmLabel: '保存署名', byField: true, by: getBy(),
      onConfirm: async (m) => { if (!setBy(m.by)) throw new ExamError(400, 'bad-request', '请填写署名'); toast('署名已更新', 'ok'); render(); }
    });
  },
  'open-audit': () => {
    S.ui.moreOpen = false;
    const m = { type: 'audit', loading: true, entries: [], error: '' };
    openModal(m);
    examApi(`/${encodeURIComponent(S.examId)}/audit`, { query: { limit: 100 } }).then((data) => {
      if (S.ui.modal !== m) return;
      m.loading = false;
      m.entries = Array.isArray(data.entries) ? data.entries : [];
      renderModal();
    }).catch((error) => {
      if (S.ui.modal !== m) return;
      m.loading = false;
      m.error = errorMessage(error);
      renderModal();
    });
  },
  'delete-exam': () => { S.ui.moreOpen = false; openDeleteExamModal(); },

  /* 模态 */
  'modal-close': () => closeModal(),
  'modal-scrim': () => closeModal(),
  'modal-confirm': () => { void runModalConfirm(); },

  /* ① setup */
  'setup-source': (el) => { S.setupUi.source = el.dataset.source === 'compose' ? 'compose' : 'existing'; renderPanelOnly(); },
  'pick-paper': (el) => pickPaper(el.dataset.paper),
  'open-picker': () => openPickerModal(),
  'toggle-batch': () => { S.setupUi.batchOpen = !S.setupUi.batchOpen; renderPanelOnly(); },
  'batch-apply': (el) => {
    const type = el.dataset.type || '';
    const questions = S.paper?.questions || [];
    const value = parseScoreValue(S.setupUi.batchValues[type] ?? '');
    if (!Number.isFinite(value)) { toast('请先填写合法分值（0.5 的倍数，0.5–100）', 'bad'); return; }
    const onlyEmpty = S.setupUi.batchOnlyEmpty === true;
    let applied = 0; let skipped = 0;
    for (const q of questions) {
      const currentType = String(S.setupUi.types[q.bankId] ?? q.type ?? '').trim() || '未分类';
      if (currentType !== type) continue;
      const existing = String(S.setupUi.scores[q.bankId] ?? '').trim();
      if (onlyEmpty && existing !== '' && Number.isFinite(parseScoreValue(existing))) { skipped += 1; continue; }
      S.setupUi.scores[q.bankId] = String(value);
      const input = document.querySelector(`[data-score="${CSS.escape(q.bankId)}"]`);
      if (input) input.value = String(value);
      updateScoreRow(q.bankId);
      applied += 1;
    }
    toast(applied ? `已为 ${type} ${applied} 题设为 ${value} 分${skipped ? `（跳过已设置 ${skipped} 题）` : ''}` : `没有可更新的 ${type} 题目`, applied ? 'ok' : 'info');
  },
  'suggest-scores': () => {
    for (const q of S.paper?.questions || []) {
      if (String(S.setupUi.scores[q.bankId] ?? '').trim() !== '') continue;
      const qtype = S.setupUi.types[q.bankId] ?? q.type;
      const hint = Number.isFinite(Number(q.scoreHint)) && q.scoreHint ? Number(q.scoreHint) : defaultScoreByType(qtype);
      S.setupUi.scores[q.bankId] = String(hint);
    }
    renderPanelOnly();
  },
  'save-config': (el) => { void saveConfig({ next: el.dataset.next === '1' }); },
  'toggle-roster': () => { S.setupUi.rosterOpen = !S.setupUi.rosterOpen; renderPanelOnly(); },
  'parse-roster': () => parseRosterText(),
  'save-roster': () => { void saveRoster(); },
  'clear-roster': () => {
    openConfirm({
      title: '清空名单', bodyHtml: '<div class="alert alert--warn"><span class="alert__icon">!</span><div class="alert__body">将清空本场全部学生名单（已有扫描映射不受影响）。</div></div>',
      confirmLabel: '清空名单', danger: true,
      onConfirm: async () => {
        const data = await examApi(`/${encodeURIComponent(S.examId)}/roster`, { method: 'PUT', body: { by: getBy(), mode: 'replace', rows: [] } });
        if (data.roster) S.detail.exam.roster = data.roster;
        if (data.derived) S.detail.derived = data.derived;
        toast('名单已清空', 'ok');
        render();
      }
    });
  },
  'roster-file': (el) => {
    const file = el.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { S.setupUi.rosterText = String(reader.result || ''); renderPanelOnly(); };
    reader.onerror = () => toast('读取文件失败', 'bad');
    reader.readAsText(file, 'utf-8');
  },

  /* picker modal */
  'picker-type': (el) => { const m = S.ui.modal; if (m?.type !== 'picker') return; m.qtype = el.dataset.type || 'all'; m.page = 1; void loadPicker(); },
  'picker-page': (el) => {
    const m = S.ui.modal; if (m?.type !== 'picker' || m.loading) return;
    const current = Number(m.page) || 1;
    const target = el.dataset.page !== undefined ? Number(el.dataset.page) : current + (Number(el.dataset.delta) || 0);
    m.page = Math.max(1, Math.min(m.pages || 1, Number.isFinite(target) ? target : current));
    if (m.page === current) return;
    void loadPicker();
  },
  'picker-mode': (el) => {
    const m = S.ui.modal; if (m?.type !== 'picker') return;
    const mode = el.dataset.mode === 'simple' ? 'simple' : 'full';
    m.mode = mode;
    savePickStylePref(mode);
    renderModal();
  },
  'picker-toggle': (el) => {
    const m = S.ui.modal; if (m?.type !== 'picker') return;
    const id = el.dataset.id;
    if (el.checked) { if (!m.selected.includes(id)) m.selected.push(id); }
    else m.selected = m.selected.filter((x) => x !== id);
    renderModal();
  },
  'picker-remove': (el) => { const m = S.ui.modal; if (m?.type !== 'picker') return; m.selected = m.selected.filter((x) => x !== el.dataset.id); renderModal(); },
  'picker-clear': () => { const m = S.ui.modal; if (m?.type !== 'picker') return; m.selected = []; renderModal(); },
  'picker-confirm': () => { void confirmPicker(); },

  /* ② artifacts */
  'gen-artifact': (el) => { void startArtifact(el.dataset.kind, false); },
  'regen-artifact': (el) => openRegenConfirm(el.dataset.kind),
  'refresh-check': () => {
    void Promise.all([loadCheck(), loadArtifacts(), loadPaper(), loadArtifactsPaperDetail(true)])
      .then(() => renderPanelOnly())
      .catch((e) => toast(`检查失败：${errorMessage(e)}`, 'bad'));
  },
  'paper-detail-retry': () => {
    void loadArtifactsPaperDetail(true).then(() => { if (S.view === 'exam' && S.stage === 'artifacts') renderPanelOnly(); });
  },
  'paper-detail-style': (el) => {
    const style = el.dataset.style === 'simple' ? 'simple' : 'full';
    S.artifactsUi.style = style;
    savePickStylePref(style);
    renderPanelOnly();
  },
  'cancel-job': (el) => {
    const jobId = el.dataset.job;
    if (!jobId) return;
    void cancelJob(jobId).then(() => { if (S.view === 'exam') renderPanelOnly(); });
  },
  'download': (el) => { void downloadArtifact(el.dataset.url, el.dataset.name); },

  /* ③ keys */
  'solve-all': () => { void startSolve(); },
  'solve-one': (el) => { void startSolve([el.dataset.bank]); },
  'freeze-row': (el) => { void freezeRow(el.dataset.bank); },
  'resplit': (el) => openResplitConfirm(el.dataset.bank),
  'freeze-all': () => { void freezeAll(); },
  'editor-open': (el) => { void openEditorModal(el.dataset.bank); },
  'editor-retry': () => { const m = S.ui.modal; if (m?.type === 'editor') { m.loading = true; m.error = ''; renderModal(); openEditorModal(m.bankId); } },
  'backfill-open': () => { void openBackfillModal(); },
  'backfill-retry': () => { const m = S.ui.modal; if (m?.type === 'backfill') void reloadBackfillDry(m); },
  'backfill-confirm': () => { void runBackfillConfirm(); },
  'lock-open': () => openLockModal(),
  'unlock-open': () => openUnlockModal(),
  'goto-settings': () => { window.location.hash = '#/settings'; },

  /* ④ scans */
  'runtime-install': () => { void installRuntime(); },
  'upload-click': () => {
    const input = viewRoot.querySelector('input[data-act="upload-file"]');
    if (input) input.click();
  },
  'upload-file': (el) => { const file = el.files?.[0]; if (file) handleUploadFile(file); el.value = ''; },
  'toggle-upload': () => { S.scans.showUpload = !S.scans.showUpload; renderPanelOnly(); },
  'refresh-scans': () => { void loadScans().then(() => loadManifest(S.scans.scanId)).then(() => renderPanelOnly()).catch((e) => toast(`刷新失败：${errorMessage(e)}`, 'bad')); },
  'scan-cancel': (el) => { void cancelScan(el.dataset.scan); },
  'scan-select': (el) => selectScan(el.dataset.scan),
  'delete-scan-open': (el) => openDeleteScanModal(el.dataset.scan),
  'clear-grading-open': () => openClearGradingModal(),
  'scan-tab': (el) => { S.scans.tab = el.dataset.tab; renderPanelOnly(); },
  'page-select': (el) => { S.scans.pageIdx = Number(el.dataset.idx) || 0; S.scans.zoom = 1; S.scans.rot = 0; renderPanelOnly(); },
  'page-prev': () => { S.scans.pageIdx = Math.max(0, S.scans.pageIdx - 1); S.scans.zoom = 1; S.scans.rot = 0; renderPanelOnly(); },
  'page-next': () => { const total = (S.scans.manifest?.pages || []).length; S.scans.pageIdx = Math.min(Math.max(0, total - 1), S.scans.pageIdx + 1); S.scans.zoom = 1; S.scans.rot = 0; renderPanelOnly(); },
  'zoom-in': () => { if (S.ui.modal?.type === 'img') { S.ui.modal.zoom = Math.min(3, (S.ui.modal.zoom || 1) + 0.25); renderModal(); } else { S.scans.zoom = Math.min(3, (S.scans.zoom || 1) + 0.25); applyImgTransform(); } },
  'zoom-out': () => { if (S.ui.modal?.type === 'img') { S.ui.modal.zoom = Math.max(0.5, (S.ui.modal.zoom || 1) - 0.25); renderModal(); } else { S.scans.zoom = Math.max(0.5, (S.scans.zoom || 1) - 0.25); applyImgTransform(); } },
  'zoom-fit': () => { if (S.ui.modal?.type === 'img') { S.ui.modal.zoom = 1; S.ui.modal.rot = 0; renderModal(); } else { S.scans.zoom = 1; S.scans.rot = 0; applyImgTransform(); } },
  'rotate': () => { S.scans.rot = (S.scans.rot + 90) % 360; applyImgTransform(); },
  'img-open': (el) => {
    const kind = el.dataset.kind;
    const scanId = el.dataset.scan || S.scans.scanId;
    if (kind === 'pages') {
      const manifest = S.scans.manifest;
      const pages = manifest?.pages || [];
      const items = pages.map((p, i) => ({ src: scanImageUrl(scanId, 'pages', `${p.page}.png`), caption: `第 ${i + 1} 页` }));
      const idx = Math.max(0, pages.findIndex((p) => p.page === String(el.dataset.name || '').replace(/\.png$/, '')));
      openModal({ type: 'img', items, idx, zoom: 1, rot: 0 });
    } else if (kind === 'cells') {
      const items = S.scans.cellViewer || [{ src: el.src, caption: el.dataset.caption || '' }];
      const idx = Math.max(0, items.findIndex((item) => item.src === el.src));
      openModal({ type: 'img', items, idx, zoom: 1, rot: 0 });
    }
  },
  'cell-open': (el) => {
    const items = S.scans.cellViewer || [];
    const idx = Number(el.dataset.idx) || 0;
    if (!items.length) return;
    openModal({ type: 'img', items, idx, zoom: 1, rot: 0 });
  },
  'cell-open-one': (el) => {
    const src = scanImageUrl(el.dataset.scan, 'cells', el.dataset.name);
    openModal({ type: 'img', items: [{ src, caption: el.dataset.caption || '' }], idx: 0, zoom: 1, rot: 0 });
  },
  'img-prev': () => { const m = S.ui.modal; if (m?.type !== 'img') return; m.idx = (m.idx - 1 + m.items.length) % m.items.length; renderModal(); },
  'img-next': () => { const m = S.ui.modal; if (m?.type !== 'img') return; m.idx = (m.idx + 1) % m.items.length; renderModal(); },
  'assign-select': (el) => {
    const groupId = el.dataset.group;
    if (!groupId) return;
    S.scans.mappingEdits[groupId] = el.value || null;
    renderPanelOnly();
  },
  'assign-input': (el) => {
    const groupId = el.dataset.group;
    if (!groupId) return;
    S.scans.mappingEdits[groupId] = String(el.value || '').trim() || null;
  },
  'absent-toggle': (el) => {
    const no = String(el.dataset.no || '');
    if (!no) return;
    if (el.checked) S.scans.absent.add(no); else S.scans.absent.delete(no);
    S.scans.absentTouched = true;
    renderPanelOnly();
  },
  'students-save': () => { const scan = currentScan(); if (scan) void saveStudents(scan.scanId); },

  /* ⑤ grading */
  'grade-tab': (el) => {
    const tab = el.dataset.tab;
    if (!['objective', 'ai', 'manual'].includes(tab)) return;
    S.grading.tab = tab;
    renderPanelOnly();
    if (tab === 'manual') void loadQueue().then(() => renderPanelOnly());
    if (tab === 'ai') void loadEstimate().then(() => renderPanelOnly());
  },
  'run-objective': () => { void runObjective(); },
  'run-ai': () => { void runAi(); },
  'goto-manual': (el) => {
    S.grading.tab = 'manual';
    S.queue.filter = el.dataset.filter || 'pending';
    renderPanelOnly();
    void loadQueue().then(() => renderPanelOnly());
  },
  'manual-filter': (el) => {
    S.queue.filter = el.dataset.filter || 'pending';
    S.queue.idx = 0;
    renderPanelOnly();
    void loadQueue().then(() => renderPanelOnly());
  },
  'manual-order': (el) => {
    const item = currentQueueItem();
    S.queue.order = el.dataset.order === 'student' ? 'student' : 'question';
    if (item) {
      const idx = sortedQueueItems().findIndex((it) => it.scanId === item.scanId && it.groupId === item.groupId && it.bankId === item.bankId);
      S.queue.idx = Math.max(0, idx);
    }
    renderPanelOnly();
  },
  'queue-select': (el) => {
    S.queue.idx = Number(el.dataset.idx) || 0;
    syncQueueDrafts();
    renderPanelOnly();
    const item = currentQueueItem();
    if (item) void ensureQueueImage(item).then(() => { if (S.view === 'exam' && S.stage === 'grading') renderPanelOnly(); });
  },
  'queue-prev': () => {
    if (!S.queue.items.length) return;
    S.queue.idx = Math.max(0, S.queue.idx - 1);
    syncQueueDrafts();
    renderPanelOnly();
    const item = currentQueueItem();
    if (item) void ensureQueueImage(item).then(() => { if (S.view === 'exam' && S.stage === 'grading') renderPanelOnly(); });
  },
  'queue-next': () => {
    if (!S.queue.items.length) return;
    S.queue.idx = Math.min(S.queue.items.length - 1, S.queue.idx + 1);
    syncQueueDrafts();
    renderPanelOnly();
    const item = currentQueueItem();
    if (item) void ensureQueueImage(item).then(() => { if (S.view === 'exam' && S.stage === 'grading') renderPanelOnly(); });
  },
  'manual-quick': (el) => { S.queue.scoreDraft = el.dataset.value || ''; renderPanelOnly(); },
  'manual-save': () => { void saveManual({ next: false }); },
  'manual-save-next': () => { void saveManual({ next: true }); },
  'manual-revoke': () => { void revokeManual(); },
  'manual-batch': () => openBatchModal(),

  /* ⑥ results */
  'result-view': (el) => { S.resultsUi.view = el.dataset.view || 'students'; S.resultsUi.exportMenu = false; renderPanelOnly(); },
  'result-filter': (el) => { S.resultsUi.filter = el.dataset.filter || 'all'; renderPanelOnly(); },
  'toggle-export-menu': () => { S.resultsUi.exportMenu = !S.resultsUi.exportMenu; renderPanelOnly(); },
  'export-file': (el) => { void exportFile(el.dataset.format || 'csv', el.dataset.layout || 'score'); },
  'open-cell': (el) => { void openCellModal(el.dataset.student, el.dataset.bank); },
  'cell-save': () => { void saveCellScore(); },
  'cell-goto-manual': (el) => {
    const bank = el.dataset.bank;
    S.ui.modal = null;
    renderModal();
    S.stage = 'grading';
    S.grading.tab = 'manual';
    S.queue.filter = 'pending';
    syncHash();
    render();
    void ensureStageData(S._token).then(() => {
      const idx = sortedQueueItems().findIndex((it) => it.bankId === bank);
      if (idx >= 0) { S.queue.idx = idx; syncQueueDrafts(); renderPanelOnly(); }
    });
  },
  'jump-blocker': (el) => {
    const code = el.dataset.code;
    if (code === 'scans-missing' || code === 'unresolved-student' || code === 'duplicate-sheet') { ACTIONS['switch-stage']({ dataset: { stage: 'scans' } }); }
    else if (code === 'missing-judgments' || code === 'manual-pending' || code === 'grading-running') { ACTIONS['switch-stage']({ dataset: { stage: 'grading' } }); }
  },
  'publish-open': () => openPublishModal(),
  'reopen-open': () => openReopenModal(),
  'archive-open': () => openArchiveModal()
};

async function dispatchAction(el, event) {
  const act = el.dataset.act;
  if (!act) return;
  const handler = ACTIONS[act];
  if (!handler) return;
  try {
    await handler(el, event);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    toast(`操作失败：${errorMessage(error)}`, 'bad');
  }
}

/* ---------- 全局键盘 ---------- */
function onKeydown(event) {
  const m = S.ui.modal;
  if (event.key === 'Escape') {
    if (m) { event.preventDefault(); closeModal(); return; }
    if (S.ui.moreOpen) { S.ui.moreOpen = false; renderPanelOnly(); return; }
  }
  if (m?.type === 'img') {
    if (event.key === 'ArrowLeft') { event.preventDefault(); ACTIONS['img-prev'](); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); ACTIONS['img-next'](); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); ACTIONS['zoom-in'](); return; }
    if (event.key === '-') { event.preventDefault(); ACTIONS['zoom-out'](); return; }
    if (event.key === '0') { event.preventDefault(); ACTIONS['zoom-fit'](); return; }
  }
  if (m?.type === 'confirm' && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    void runModalConfirm();
    return;
  }
  if (S.view !== 'exam' || S.stage !== 'grading' || S.grading.tab !== 'manual' || m) return;
  const target = event.target;
  const typing = target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    void saveManual({ next: true });
    return;
  }
  if (typing) return;
  if (event.key === 'ArrowUp' || event.key === 'k') { event.preventDefault(); ACTIONS['queue-prev'](); }
  else if (event.key === 'ArrowDown' || event.key === 'j') { event.preventDefault(); ACTIONS['queue-next'](); }
}

/* ---------- 可见性变化：恢复轮询 ---------- */
function onVisibilityChange() {
  if (document.hidden) return;
  if (S.view === 'exam' && S.stage === 'scans' && currentScan()?.status === 'running') startScanPoll(S.scans.scanId);
}

/* ========================================================================== *
 * §7 启动
 * ========================================================================== */

function onSpaceEvent(event) {
  const detail = event.detail || {};
  if (detail.space === 'exams') handleRoute(parseExamHash(), { force: true });
  else onLeaveExams();
}

function init() {
  viewRoot = document.querySelector('.view[data-view="exams"]');
  if (!viewRoot) return;
  S.ui.by = readStoredBy();
  let root = $('#exam-root', viewRoot);
  if (!root) {
    root = document.createElement('div');
    root.id = 'exam-root';
    viewRoot.appendChild(root);
  }
  modalRoot = $('#exam-modal-root', viewRoot);
  if (!modalRoot) {
    modalRoot = document.createElement('div');
    modalRoot.id = 'exam-modal-root';
    modalRoot.className = 'exam-modal-root';
    modalRoot.hidden = true;
    document.body.appendChild(modalRoot);
  }
  toastWrap = $('#exam-toast-wrap', viewRoot);
  if (!toastWrap) {
    toastWrap = document.createElement('div');
    toastWrap.id = 'exam-toast-wrap';
    toastWrap.className = 'exam-toast-wrap';
    document.body.appendChild(toastWrap);
  }
  bindInputs();
  window.addEventListener('pb:space', onSpaceEvent);
  window.addEventListener('message', onEditorMessage);
  window.addEventListener('hashchange', () => {
    if (!viewRoot || viewRoot.hidden) return;
    if (!window.location.hash.startsWith('#/exams')) return;
    const route = parseExamHash();
    if (!route) return;
    if (route.examId && S.view === 'exam' && S.examId === route.examId && route.stage === S.stage) return;
    if (!route.examId && S.view === 'list' && S.list.loading) return;
    handleRoute(route);
  });
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('beforeunload', () => { stopPolls(); });
  if (window.location.hash.startsWith('#/exams') && !viewRoot.hidden) handleRoute(parseExamHash(), { force: true });
}

/** 刷新后恢复的考试任务：收尾时按任务类型刷新当前考试页数据。 */
function refreshExamAfterRestoredTask(task) {
  const ctx = task.context || {};
  const examId = ctx.examId || task.job?.examId || '';
  if (!examId || S.view !== 'exam' || S.examId !== examId) return;
  const job = task.job || { id: task.id, status: task.status, error: task.error };
  S.jobs[task.id] = job;
  updateJobProgress(task.id, job);
  const key = inferExamJobKey(task);
  if (key === 'keys-solve') {
    if (S.activeJobs.keysSolve === task.id) delete S.activeJobs.keysSolve;
    void (async () => {
      try { await loadDetail({ syncForm: false }); await loadKeys(); render(); }
      catch (error) { toast(`刷新失败：${errorMessage(error)}`, 'bad'); }
    })();
  } else if (key === 'grade-objective' || key === 'grade-ai') {
    const activeKey = key === 'grade-objective' ? 'gradeObjective' : 'gradeAi';
    if (S.activeJobs[activeKey] === task.id) delete S.activeJobs[activeKey];
    void (async () => {
      try {
        await loadDetail({ syncForm: false });
        await Promise.all([loadGrade(), loadResults(), loadEstimate()]);
        if (key === 'grade-ai' && S.grading.tab === 'manual') await loadQueue();
        render();
      } catch (error) { toast(`刷新失败：${errorMessage(error)}`, 'bad'); }
    })();
  }
}

function registerExamJobSource() {
  const tracker = examJobTracker();
  if (!tracker) return;
  tracker.registerSource('exam', {
    autoClose: true,
    restoreSync() { syncExamTrackerTasks(); },
    onSettled(task) { refreshExamAfterRestoredTask(task); },
    viewResult(task) {
      const ctx = task.context || {};
      const examId = ctx.examId || task.job?.examId || '';
      if (!examId) return;
      const jobType = task.job?.type || '';
      const stage = ctx.targetStage || (jobType === 'exam-keys' ? 'keys' : (jobType === 'exam-grade' ? 'grading' : (ctx.stage || 'keys')));
      const hash = `#/exams/${encodeURIComponent(examId)}/${stage}`;
      if (window.location.hash !== hash) { window.location.hash = hash; return; }
      if (S.view === 'exam' && S.examId === examId) handleRoute({ examId, stage }, { force: true });
    }
  });
}

// 模块执行期即注册（早于 DOMContentLoaded 后的 tracker 恢复流程）
registerExamJobSource();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
