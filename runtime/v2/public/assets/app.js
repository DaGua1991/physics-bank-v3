/* ============================================================
   物理题库 v3 · 界面交互
   说明：当前为界面预览版，题目 / 统计 / 识别结果为演示数据；
   与 DSH 宿主的路由接入点集中标注在文件末尾。
   ============================================================ */

'use strict';

(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  /** 全局 AI / 长任务进度跟踪器（assets/job-tracker.js，先于本文件加载；统一弹窗 + 悬浮条 + 刷新恢复）。 */
  const JOB = window.PBJobTracker || null;

  const SPACES = { home: '首页', bank: '题库', papers: '精品卷', exams: '考试阅卷', manage: '入库', judge: '判卷', trash: '回收站', tools: '工具箱', settings: '设置' };
  // 旧深链名 → 智能入库（旧页面已下线，只把旧书签落在新入口）
  const LEGACY_MANAGE_SPACES = new Set(['inbox', 'intake', 'fastintake']);
  // 旧判卷页已从前端隐去（2026-12-27）：入口隐藏、旧深链落到「考试阅卷」；页面与后端接口暂留，待考试阅卷跑通后再清理
  const RETIRED_SPACES = new Set(['judge']);

  const SCENES = {
    ocean: { name: '大海蓝天', tone: 'light' },
    rain: { name: '窗外下雨', tone: 'dark' },
    fire: { name: '星空篝火', tone: 'dark' },
    forest: { name: '深山森林', tone: 'dark' },
    light: { name: '亮色', tone: 'light' },
    dark: { name: '暗色', tone: 'dark' }
  };

  const STORE_KEY = 'physics-bank-v2.scene';

  /** DSH 主区 iframe 会把当前会话 id 放在查询串里；题库根可能跟随会话工作区。 */
  const SESSION_ID = new URLSearchParams(window.location.search).get('sessionId') || '';
  const API_PREFIX = '/physics-bank';
  const API_V2 = '/physics-bank-v2';
  const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
  const MODEL_OCR = 'glm-ocr:latest';
  const MODEL_CLEAN = 'qwen3:1.7b';
  const POEM_INTERVAL_MS = 40000;

  const POEMS = [
    {
      title: '定风波 · 莫听穿林打叶声',
      lines: ['莫听穿林打叶声，何妨吟啸且徐行。', '竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。']
    },
    {
      title: '菩萨蛮 · 水到渠成',
      lines: ['心苗自向光中长，深研不问封侯榜。得失付闲云，一池春水温。', '身闲天地阔，志定风波没。莫问果何时，渠成花自开。']
    }
  ];

  const CLOCK_STORE_KEY = 'physics-bank-v2.fullscreen-clock';
  const clockState = { open: false, target: '', start: '', label: '决赛', template: '距离{label}结束还有{days}天{hours}小时{minutes}分{seconds}秒', finishedNotified: false };
  const CLOCK_QUOTES = ['静水流深，功到自成。','此刻的你，已是最好的你。','信任你的准备，剩下的交给时间。','每一道题，都是你熟悉的风景。','深呼吸，回到当下，你能应对。','恒星不急于发光，它只是燃烧。','你走过的每一步，都算数。','不必追赶时间，你已经在时间里。','答案不在别处，在你的思考中。','今日安住，明日从容。','心若止水，笔自生风。','慢一点，稳一点，路就在脚下。','你已蓄力多时，此刻只需从容绽放。','把心放回当下，把答案交给笔尖。','静，是此刻最大的力量。','你准备好了，只是还没察觉。','你的积累，早已藏在每一次练习里。','别急，好结果都在路上。','心静了，题就顺了。','从容落笔，便是最好的自己。'];
  const CLOCK_BLESSINGS = ['沉心静气，笔下有神！','心平气和，从容应考！','静水流深，厚积薄发！','心如止水，专注当下！','稳住节奏，步步为营！','气定神闲，成竹在胸！','行稳致远，静待花开！','不慌不忙，落笔从容！','深呼吸，稳住，你能行！','心静则明，明则能断！'];
  const clockTemplateDefault = '距离{label}结束还有{days}天{hours}小时{minutes}分{seconds}秒';

  const ICON = (id) => `<svg class="icon"><use href="#i-${id}"></use></svg>`;

  /** 单一工具注册表：卡片、常用工具、任务标签、标题都从这里取。 */
  const TOOL_REGISTRY = [
    { id: 'quick:docx', jobId: 'docx-images', selector: 'article.tool-card[data-quick-tool="docx"]', label: 'docx 提图', subtitle: '从 Word 正文提取图片，按显示宽度输出', icon: 'doc', open: () => openQuickTool('docx') },
    { id: 'quick:columns', jobId: 'columns', selector: 'article.tool-card[data-quick-tool="columns"]', label: 'LaTeX 分栏', subtitle: '空行分隔两段，生成 minipage', icon: 'grid', open: () => openQuickTool('columns') },
    { id: 'quick:format', jobId: 'format', selector: 'article.tool-card[data-dagua-tool="format"]', label: '格式清洗', subtitle: '整理物理量、单位与公式，并做保真校验', icon: 'wand', open: () => openQuickTool('format') },
    { id: 'pdf', jobId: 'pdf-to-image', selector: 'article.tool-card[data-pdf2img-open]', label: 'PDF → 高清图', subtitle: 'Ghostscript 逐页渲染 PNG', icon: 'image', open: () => openPdf2Img() },
    { id: 'quick:image', jobId: 'image', selector: 'article.tool-card[data-dagua-tool="image"]', label: '图片预处理', subtitle: '分析版面、裁切题图与去背景', icon: 'image', open: () => openQuickTool('image') },
    { id: 'quick:ocr', jobId: 'ocr', selector: 'article.tool-card[data-dagua-tool="ocr"]', label: '截图 OCR', subtitle: '识别截图中的文字与公式，结果可校对', icon: 'search', open: () => openQuickTool('ocr') },
    { id: 'catalog-editor', jobId: 'catalog-editor', selector: 'article.tool-card[data-catalog-editor-open]', label: '目录树编辑', subtitle: '维护知识点树与高考章节目录', icon: 'tasks', open: () => openCatalogEditor() },
    { id: 'jobs', jobId: 'jobs', selector: 'article.tool-card[data-jobs-open]', label: '任务', subtitle: '工具箱任务的进度、产物、取消和清理', icon: 'tasks', open: () => openJobs() }
  ];
  const LEGACY_TOOL_IDS = { docx: 'quick:docx', columns: 'quick:columns', format: 'quick:format', ocr: 'quick:ocr', image: 'quick:image', pdf: 'pdf', jobs: 'jobs', 'docx-images': 'quick:docx' };
  const normalizeToolId = (id) => { const value = LEGACY_TOOL_IDS[id] ?? id; return toolById(value) ? value : null; };
  function toolById(id) { return TOOL_REGISTRY.find((tool) => tool.id === id) ?? null; }
  function toolByJobId(id) { return TOOL_REGISTRY.find((tool) => tool.jobId === id) ?? null; }

  const JOB_STATUS = { queued: '排队中', running: '进行中', 'waiting-user': '等待处理', 'waiting-figures': '等待图-题确认', 'waiting-pdf': '等待 PDF', done: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消', error: '失败', finished: '已完成', unknown: '未知' };
  const jobStatusText = (status) => JOB_STATUS[status] ?? String(status ?? '');

  const PAGE_STORE_KEY = 'physics-bank-v2.pages.v1';
  /** /similar 返回的命中题元数据，供判重徽标悬停题卡使用（不依赖当前分页列表）。 */
  const similarPreviewItems = new Map();
  function readSavedPage(space, fallback = 1) {
    try {
      const saved = JSON.parse(localStorage.getItem(PAGE_STORE_KEY) || '{}');
      const page = Number(saved?.[space]);
      return Number.isInteger(page) && page > 0 ? page : fallback;
    } catch { return fallback; }
  }
  function rememberPage(space, page) {
    try {
      const saved = JSON.parse(localStorage.getItem(PAGE_STORE_KEY) || '{}');
      saved[space] = Math.max(1, Math.trunc(Number(page) || 1));
      localStorage.setItem(PAGE_STORE_KEY, JSON.stringify(saved));
    } catch { /* ignore */ }
  }

  /** 工作台知识点 / 章节树的数据缓存（打开编辑框时按需加载一次）。 */
  const metaTreeState = { data: null };

  const state = {
    space: 'home',
    filterTreeTab: 'knowledge',
    filterTrees: { knowledge: null, catalog: null, papers: null, sources: null },
    filterTreeSearch: '',
    filterTreeExpanded: new Set(),
    filterTreeCollapsed: new Set(),
    filterTreeInitialized: false,
    paperBusy: false,
    paperChecked: new Set(),
    /** 精品卷页（2026-12-09）：列表 + 文件夹/来源树 + 深链详情。 */
    paperGallery: {
      nodes: [], stats: null, folder: '', search: '', sort: 'recommend',
      page: 1, pageSize: 18,
      view: (() => { try { return localStorage.getItem('physics-bank-v2.papers.view') === 'list' ? 'list' : 'shelf'; } catch { return 'shelf'; } })(),
      loading: false, error: null, detail: null, detailLoading: false
    },
    features: { spaces: null, tools: null, user: 'default', loaded: false },
    scene: 'ocean',
    cart: new Set(),
    cartData: new Map(),
    drawerOpen: false,
    drawerTab: 'cart',
    smartTab: 'entry',
    filters: { type: 'all', track: new Set(), stage: new Set(), kind: new Set(), review: new Set(), knowledgeGroups: new Set(), catalog: new Set(), sources: new Set(), paperId: '', search: '' },
    /** 筛选选择集（决策 1）：{ mode:'filter', snapshot, signature, count, precheck }；仅内存，不写题库/不改试题栏。 */
    selection: null,
    showAnswers: false,
    /** 单题答案覆盖：id -> boolean；未覆盖时跟随全局 showAnswers。 */
    answerOverrides: new Map(),
    bank: {
      items: [],
      texts: {},
      facets: null,
      total: 0,
      page: readSavedPage('bank', 1),
      pages: 1,
      pageSize: 10,
      loading: false,
      error: null,
      textsError: null,
      requestId: 0
    },
    paletteOpen: false
  };
  let toastTimer = 0;
  let closeTimer = 0;
  let dragCartId = null;
  let dragDetailItemId = null;
  let dragDetailGroupKey = '';
  let detailPreviewTimer = 0;
  let detailPreviewId = '';
  let dashboardStats = null;
  const CART_STORAGE_KEY = 'physics-bank-v2.cart.v1';
  let trayPreviewId = '';
  let trayPreviewPoint = { x: 0, y: 0 };
  let trayPreviewCorner = '';
  let trayPreviewCtx = null;
  const textRequests = new Map();

  /* ------------------------------------------------------------------ */
  /* 通用工具                                                           */
  /* ------------------------------------------------------------------ */

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(value) {
    return Number(value).toLocaleString('zh-CN');
  }

  /* Electron 里 window.prompt 会直接抛错（prompt() is not supported），
     所以重命名、锁定备注、冻结署名都走这个页面内弹窗。 */
  function askText({ title = '输入', hint = '', value = '', placeholder = '', okText = '确定' } = {}) {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'ask-modal';
      dialog.innerHTML = `<form method="dialog" class="ask-modal-box"><h3>${escapeHtml(title)}</h3>${hint === '' ? '' : `<p>${escapeHtml(hint)}</p>`}<input id="ask-modal-input" placeholder="${escapeHtml(placeholder)}" autocomplete="off"><div class="ask-modal-actions"><button class="btn btn--ghost btn--sm" type="submit" value="cancel">取消</button><button class="btn btn--primary btn--sm" type="submit" value="ok">${escapeHtml(okText)}</button></div></form>`;
      document.body.append(dialog);
      const input = dialog.querySelector('input');
      input.value = value;
      dialog.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); dialog.close('ok'); } });
      dialog.addEventListener('close', () => { const ok = dialog.returnValue === 'ok'; const text = input.value.trim(); dialog.remove(); resolve(ok ? text : null); });
      dialog.showModal();
      input.focus();
      input.select();
    });
  }

  /**
   * 三选确认对话框（清除当前编辑题目用）：返回 'save' / 'discard' / 'cancel'。
   * 与 askText 同款页面内 <dialog>，避开 Electron 对原生 confirm 按钮文案的限制。
   */
  function askChoice({ title = '请确认', hint = '', choices = [] } = {}) {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'ask-modal';
      const buttons = (Array.isArray(choices) && choices.length > 0 ? choices : [
        { value: 'ok', label: '确定', kind: 'primary' }
      ]).map((choice) => `<button class="btn btn--${choice.kind === 'primary' ? 'primary' : 'ghost'} btn--sm" type="submit" value="${escapeHtml(choice.value)}">${escapeHtml(choice.label)}</button>`).join('');
      dialog.innerHTML = `<form method="dialog" class="ask-modal-box"><h3>${escapeHtml(title)}</h3>${hint === '' ? '' : `<p>${escapeHtml(hint)}</p>`}<div class="ask-modal-actions ask-modal-actions--wrap">${buttons}</div></form>`;
      document.body.append(dialog);
      dialog.addEventListener('close', () => { const value = dialog.returnValue || 'cancel'; dialog.remove(); resolve(value); });
      dialog.showModal();
    });
  }

  /** 列表换页后回到列表顶部：列表自己滚就归零，否则找最近的可滚动祖先对齐。 */
  function scrollListToTop(target) {
    const el = typeof target === 'string' ? $(target) : target;
    if (!el) return;
    const scrollable = (node) => {
      if (!node) return false;
      const style = getComputedStyle(node);
      return /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
    };
    if (scrollable(el)) { el.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    let node = el.parentElement;
    while (node && node !== document.documentElement && node !== document.body) {
      if (scrollable(node)) {
        const top = el.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop - 10;
        node.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        return;
      }
      node = node.parentElement;
    }
    const viewport = $('#viewport');
    if (viewport) {
      const top = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop - 10;
      viewport.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  function showToast(text) {
    const toast = $('#toast');
    if (!toast) return;
    $('#toast-text').textContent = text;
    toast.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-show'), 2600);
  }

  /** 写库规范提示：自动无损修复数 + 剩余 A 级提示（只提示，不阻断保存） */
  function specNoticeSuffix(result) {
    const fixed = Number(result?.specFixed) || 0;
    const list = Array.isArray(result?.specWarnings) ? result.specWarnings : [];
    const parts = [];
    if (fixed > 0) parts.push(`已自动修复 ${fixed} 处规范问题`);
    if (list.length > 0) parts.push(`规范提示 ${list.length} 条：${list[0].id} ${list[0].message}${list.length > 1 ? ' 等' : ''}`);
    return parts.length ? ` · ${parts.join('；')}` : '';
  }

  /* 剪贴板反馈：统一错误归因，避免「失败但静默」 */
  function clipboardErrorText(error, action = '操作') {
    const message = String(error?.message ?? error ?? '');
    if (/permission|denied|not allowed|no permission|权限/i.test(message)) {
      return `${action}失败：剪贴板权限被拒绝，请允许访问剪贴板`;
    }
    if (/secure context|insecure|not secure|https/i.test(message)) {
      return `${action}失败：当前页面不是安全上下文，剪贴板不可用`;
    }
    return `${action}失败：${message || '未知错误'}`;
  }

  function copyTextToClipboard(text, label = '内容') {
    if (!text) { showToast(`没有可复制的${label}`); return; }
    if (!navigator.clipboard?.writeText) {
      showToast('复制失败：当前浏览器不支持剪贴板写入');
      return;
    }
    void navigator.clipboard.writeText(text)
      .then(() => showToast(`已复制 ${text.length} 字`))
      .catch((error) => showToast(clipboardErrorText(error, '复制')));
  }

  function setLoading(button, loadingText) {
    if (!button) return () => {};
    const original = button.innerHTML;
    button.classList.add('is-loading');
    button.innerHTML = `${ICON('refresh')}${escapeHtml(loadingText)}`;
    return () => {
      button.classList.remove('is-loading');
      button.innerHTML = original;
    };
  }

  function greetingOf(hour) {
    if (hour < 5) return '夜深了';
    if (hour < 9) return '早上好';
    if (hour < 12) return '上午好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    if (hour < 22) return '晚上好';
    return '夜深了';
  }

  /* ------------------------------------------------------------------ */
  /* 宿主 API                                                           */
  /* ------------------------------------------------------------------ */

  function withSession(pathname) {
    if (SESSION_ID === '') return pathname;
    const separator = pathname.includes('?') ? '&' : '?';
    return `${pathname}${separator}sessionId=${encodeURIComponent(SESSION_ID)}`;
  }

  async function requestJson(pathname, options = {}) {
    const init = {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store'
    };
    if (options.signal) init.signal = options.signal;
    if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    let response;
    try {
      response = await fetch(pathname, init);
    } catch (error) {
      const message = `请求失败：${error?.message ?? error}`;
      return { ok: false, code: 'network', error: message, message };
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const path = pathname.split('?')[0];
      const stale = (response.status === 404 || response.status === 405) && path.startsWith(API_PREFIX);
      const message = payload?.message ?? payload?.error ?? (stale
        ? `HTTP ${response.status}：宿主没有 ${path}，插件可能还是旧版，重启 DSH 后再试`
        : `HTTP ${response.status}`);
      return {
        ok: false,
        code: payload?.code ?? `http-${response.status}`,
        error: payload?.error ?? message,
        message,
        data: payload && typeof payload === 'object' ? payload : null
      };
    }
    if (payload === null || typeof payload !== 'object') {
      return { ok: false, code: 'empty-response', error: '宿主返回了空响应', message: '宿主返回了空响应' };
    }
    return payload;
  }

  /**
   * 统一客户端：v1/v3 共用 session、JSON、错误和超时入口。
   * apiJson/apiV2 仅保留为调用点迁移别名。
   */
  function apiRequest(pathname, options = {}) {
    const next = { ...options };
    if (next.body !== undefined && next.body !== null && typeof next.body === 'object'
      && SESSION_ID !== '' && next.body.sessionId === undefined) {
      next.body = { ...next.body, sessionId: SESSION_ID };
    }
    return requestJson(withSession(pathname), next);
  }

  function apiJson(pathname, options = {}) { return apiRequest(pathname, options); }
  function apiV2(pathname, options = {}) { return apiRequest(pathname, options); }

  function buildProject(body) {
    return apiJson(`${API_PREFIX}/build`, { method: 'POST', body });
  }

  function shortPath(value) {
    const parts = String(value ?? '').split('/').filter(Boolean);
    return parts.length === 0 ? String(value ?? '') : parts[parts.length - 1];
  }

  function setChip(text, kind = 'ok') {
    const chip = $('#tex-status-chip');
    const label = $('#tex-status-text');
    if (chip) {
      chip.classList.toggle('is-warn', kind === 'warn');
      chip.classList.toggle('is-bad', kind === 'bad');
      chip.title = text;
    }
    if (label) label.textContent = text;
  }

  function setPill(id, kind, text) {
    const pill = document.getElementById(id);
    if (!pill) return;
    pill.className = `status-pill status-pill--${kind}`;
    pill.innerHTML = `<i></i>${escapeHtml(text)}`;
  }

  function setTopbarModel(text) {
    const node = $('#topbar-model-name');
    if (node) node.textContent = text;
  }

  /* ------------------------------------------------------------------ */
  /* 首页词条                                                           */
  /* ------------------------------------------------------------------ */

  let poemIndex = 0;
  let poemSwitching = false;

  function renderPoem(index) {
    const poem = POEMS[index % POEMS.length];
    const holder = $('#home-poem');
    const title = $('#poem-title');
    const first = $('#poem-line-1');
    const second = $('#poem-line-2');
    if (!poem || !holder) return;
    holder.setAttribute('aria-label', poem.title);
    if (title) title.textContent = poem.title;
    if (first) first.textContent = poem.lines[0] ?? '';
    if (second) second.textContent = poem.lines[1] ?? '';
    if (clockState.open) updateClockOverlay();
  }

  function rotatePoem() {
    const holder = $('#home-poem');
    if (!holder || poemSwitching) return;
    poemSwitching = true;
    holder.classList.add('is-switching');
    window.setTimeout(() => {
      poemIndex = (poemIndex + 1) % POEMS.length;
      renderPoem(poemIndex);
      holder.classList.remove('is-switching');
      poemSwitching = false;
    }, 320);
  }

  /* 首页：将「问候语+词」的实测高度写入 --home-lead-h，供右侧时钟与两卡居中计算 */
  function syncHomeLeadHeight() {
    const lead = $('.home-lead');
    const single = $('.home-single');
    if (!lead || !single) return;
    const height = lead.getBoundingClientRect().height;
    if (height > 0) single.style.setProperty('--home-lead-h', `${height.toFixed(2)}px`);
  }

  function bindHomeLeadHeight() {
    syncHomeLeadHeight();
    const lead = $('.home-lead');
    if (lead && typeof ResizeObserver === 'function') {
      new ResizeObserver(syncHomeLeadHeight).observe(lead);
    }
    window.addEventListener('resize', syncHomeLeadHeight);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncHomeLeadHeight);
  }

  /* ------------------------------------------------------------------ */
  /* 场景背景                                                           */
  /* ------------------------------------------------------------------ */

  function buildSceneParticles() {
    const rain = $('#rainLayer');
    if (rain && !rain.childElementCount) {
      for (let i = 0; i < 64; i += 1) {
        const drop = document.createElement('span');
        drop.className = 'raindrop';
        drop.style.left = `${Math.random() * 112 - 5}%`;
        drop.style.height = `${30 + Math.random() * 34}px`;
        drop.style.opacity = String(0.28 + Math.random() * 0.58);
        drop.style.animationDuration = `${0.75 + Math.random() * 0.75}s`;
        drop.style.animationDelay = `${-Math.random() * 2}s`;
        rain.append(drop);
      }
    }

    const stars = $('#starLayer');
    if (stars && !stars.childElementCount) {
      for (let i = 0; i < 78; i += 1) {
        const star = document.createElement('span');
        star.className = 'star';
        star.style.left = `${Math.random() * 100}%`;
        star.style.top = `${Math.random() * 68}%`;
        star.style.opacity = String(0.18 + Math.random() * 0.7);
        star.style.animationDelay = `${-Math.random() * 5}s`;
        star.style.animationDuration = `${2.2 + Math.random() * 4.5}s`;
        if (Math.random() > 0.82) {
          star.style.width = '3px';
          star.style.height = '3px';
        }
        stars.append(star);
      }
    }

    const embers = $('#emberLayer');
    if (embers && !embers.childElementCount) {
      for (let i = 0; i < 20; i += 1) {
        const ember = document.createElement('span');
        ember.className = 'ember';
        ember.style.left = `${46 + Math.random() * 8}%`;
        ember.style.bottom = `${4 + Math.random() * 8}vh`;
        ember.style.setProperty('--dx', `${-60 + Math.random() * 120}px`);
        ember.style.animationDuration = `${2.7 + Math.random() * 2.8}s`;
        ember.style.animationDelay = `${-Math.random() * 4}s`;
        embers.append(ember);
      }
    }

    const beams = $('#beamLayer');
    if (beams && !beams.childElementCount) {
      for (let i = 0; i < 16; i += 1) {
        const beam = document.createElement('span');
        const size = 12 + Math.random() * 30;
        beam.className = 'beam';
        beam.style.width = `${size}px`;
        beam.style.height = `${size}px`;
        beam.style.left = `${Math.random() * 100}%`;
        beam.style.top = `${Math.random() * 72}%`;
        beam.style.animationDuration = `${5 + Math.random() * 7}s`;
        beam.style.animationDelay = `${-Math.random() * 8}s`;
        beams.append(beam);
      }
    }
    initFishLeap();
  }

  function initFishLeap() {
    const fish = document.querySelector('.scene-ocean .fish-jump');
    const splash = document.querySelector('.scene-ocean .fish-splash');
    const ocean = document.querySelector('.scene-ocean');
    if (!fish || !splash || !ocean) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      fish.style.opacity = '0';
      splash.style.opacity = '0';
      return;
    }
    const duration = 3000;
    const pause = 1050;
    let phase = 'fly';
    let cycleStart = performance.now();
    let pauseUntil = 0;

    const splashAt = (x, strong = false) => {
      const rect = ocean.getBoundingClientRect();
      if (!rect.width) return;
      splash.style.left = `${(x / rect.width) * 100}%`;
      splash.style.bottom = '14.5%';
      splash.style.animation = 'none';
      splash.style.opacity = '0';
      splash.getAnimations?.().forEach((animation) => animation.cancel());
      if (typeof splash.animate === 'function') {
        splash.animate([
          { opacity: 0, transform: 'translateX(-50%) scale(.15)' },
          { opacity: 1, transform: 'translateX(-50%) scale(1)', offset: .3 },
          { opacity: 0, transform: 'translateX(-50%) scale(1.55)' }
        ], { duration: strong ? 950 : 700, easing: 'ease-out' });
      }
      for (let i = 0; i < (strong ? 12 : 7); i += 1) {
        const drop = document.createElement('span');
        drop.className = 'fish-drop';
        drop.style.left = `${(x / rect.width) * 100}%`;
        drop.style.bottom = '14.5%';
        drop.style.setProperty('--dx', `${-34 + Math.random() * 68}px`);
        drop.style.setProperty('--dy', `${-34 - Math.random() * 42}px`);
        ocean.appendChild(drop);
        if (typeof drop.animate === 'function') {
          const animation = drop.animate([
            { opacity: .95, transform: 'translate(0,0) scale(1)' },
            { opacity: 0, transform: 'translate(var(--dx), var(--dy)) scale(.2)' }
          ], { duration: 700 + Math.random() * 350, easing: 'ease-out' });
          animation.finished?.then(() => drop.remove()).catch(() => drop.remove());
        } else {
          drop.remove();
        }
      }
    };

    const step = (now) => {
      requestAnimationFrame(step);
      if (phase === 'pause') {
        if (now >= pauseUntil) {
          phase = 'fly';
          cycleStart = now;
          splashAt(ocean.getBoundingClientRect().width * .18, false);
        }
        return;
      }
      const rect = ocean.getBoundingClientRect();
      if (!rect.width) return;
      const p = Math.min(1, (now - cycleStart) / duration);
      const dx = rect.width * .44;
      const lift = rect.height * .20;
      const x = dx * p;
      const y = -4 * lift * p * (1 - p);
      const slope = (4 * lift * (2 * p - 1)) / Math.max(1, dx);
      const angle = Math.atan(slope) * 180 / Math.PI;
      const scale = 1.08 - .48 * p;
      fish.style.opacity = p < .97 ? '1' : '0';
      fish.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${angle.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      if (p >= 1) {
        fish.style.opacity = '0';
        phase = 'pause';
        pauseUntil = now + pause;
        splashAt(rect.width * .18 + dx, true);
      }
    };
    fish.style.opacity = '1';
    fish.style.transform = 'translate3d(0, 0, 0) rotate(0deg) scale(1.08)';
    splashAt(ocean.getBoundingClientRect().width * .18, false);
    requestAnimationFrame(step);
  }
  function applyScene(sceneId, persist = false) {
    const next = SCENES[sceneId] ? sceneId : 'ocean';
    const info = SCENES[next];
    state.scene = next;

    document.documentElement.dataset.scene = next;
    document.documentElement.dataset.tone = info.tone;
    document.documentElement.dataset.theme = info.tone;
    document.documentElement.dataset.surface = next === 'light' || next === 'dark' ? 'static' : 'scene';

    $$('.scene').forEach((node) => node.classList.toggle('is-active', node.dataset.sceneId === next));

    const name = $('#scene-name');
    if (name) name.textContent = info.name;

    $$('[data-scene-set]').forEach((button) => {
      const active = button.dataset.sceneSet === next;
      button.classList.toggle('is-active', active);
      if (button.classList.contains('scene-swatch')) button.setAttribute('aria-pressed', String(active));
    });

    if (persist) {
      try { localStorage.setItem(STORE_KEY, next); } catch { /* 忽略隐私模式 */ }
      // 独立 Mac App 的端口每次可能不同；让 Electron 主进程把主题写进 settings.json。
      try { window.physicsBankPrefs?.saveScene?.(next); } catch { /* 浏览器/DSH 模式没有桥 */ }
      try {
        fetch('/physics-bank-v2/prefs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ scene: next }),
          keepalive: true
        }).catch(() => {});
      } catch { /* 离线/静态预览时忽略 */ }
    }
  }

  function initScene() {
    buildSceneParticles();
    let stored = 'ocean';
    try { stored = localStorage.getItem(STORE_KEY) || 'ocean'; } catch { /* 忽略 */ }
    applyScene(stored, false);
    // 宿主里的偏好比本次 origin 的 localStorage 更可靠（独立 App 端口会变）。
    // CR-21（M9）：v4 模式等登录完成再拉（消掉登录前 401 噪声）；纯 v3 立即拉；只拉一次。
    if (!window.__pb3PrefsSynced) {
      window.__pb3PrefsSynced = true;
      const syncPrefs = () => {
        void (async () => {
          try {
            const response = await fetch('/physics-bank-v2/prefs', { cache: 'no-store' });
            const data = await response.json();
            if (data?.ok === true && SCENES[data.scene]) applyScene(data.scene, false);
          } catch { /* 静态预览没有宿主 */ }
        })();
      };
      const gate = window.__PB4_GATE__;
      if (gate && gate.ready) Promise.resolve(gate.ready).then(syncPrefs, syncPrefs);
      else syncPrefs();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 导航                                                               */
  /* ------------------------------------------------------------------ */

  function toolAllowed(id) {
    return !state.features.tools || state.features.tools.includes(id);
  }

  function spaceAllowed(id) {
    if (RETIRED_SPACES.has(id)) return false;
    return !state.features.spaces || state.features.spaces.includes(id);
  }

  function applyFeatureVisibility() {
    const spaces = state.features.spaces;
    $$('.nav-item[data-space]').forEach((item) => {
      const allowed = spaceAllowed(item.dataset.space);
      item.hidden = !allowed;
      item.setAttribute('aria-hidden', String(!allowed));
    });
    for (const tool of TOOL_REGISTRY) {
      const card = document.querySelector(tool.selector);
      if (!card) continue;
      card.dataset.toolId = tool.id;
      const allowed = toolAllowed(tool.id);
      card.hidden = !allowed;
      card.setAttribute('aria-hidden', String(!allowed));
      const fav = card.querySelector('[data-tool-fav]');
      if (fav) fav.hidden = !allowed;
    }
    const grid = $('.toolbox-grid');
    if (grid) {
      const hasVisible = TOOL_REGISTRY.some((tool) => toolAllowed(tool.id) && document.querySelector(tool.selector));
      let empty = $('#toolbox-empty');
      if (!hasVisible && !empty) {
        empty = document.createElement('p');
        empty.id = 'toolbox-empty';
        empty.className = 'fineprint';
        empty.textContent = '当前账号没有可用的工具箱工具。';
        grid.after(empty);
      }
      if (empty) empty.hidden = hasVisible;
    }
    if (typeof renderFavorites === 'function') renderFavorites();
    if (typeof renderFavoriteButtons === 'function') renderFavoriteButtons();
    if (!spaceAllowed(state.space)) navigate(state.space === 'home' ? 'home' : 'home');
  }

  async function loadFeatures() {
    try {
      const result = await apiJson(`${API_V2}/features`);
      if (result && result.ok === true) {
        state.features = {
          spaces: Array.isArray(result.spaces) ? result.spaces : null,
          tools: Array.isArray(result.tools) ? result.tools : null,
          user: String(result.user ?? 'default'),
          loaded: true
        };
        applyFeatureVisibility();
      }
    } catch { /* 无宿主 / 旧服务：保持全部可用 */ }
  }

  function navigate(space, options = {}) {
    // 旧书签兼容：采集/校对/独立入库页已下线，统一落到智能入库
    if (LEGACY_MANAGE_SPACES.has(space)) {
      space = 'manage';
      options = { ...options, manageTab: 'smart', smartTab: options.smartTab ?? 'crop' };
    }
    let next = SPACES[space] ? space : 'home';
    if (RETIRED_SPACES.has(next)) next = 'exams';
    if (state.features.spaces && !state.features.spaces.includes(next)) {
      next = state.features.spaces.includes('home') ? 'home' : (state.features.spaces[0] ?? 'home');
    }
    state.space = next;
    if (next !== 'papers' && pgPicker.open) pgPickerClose();

    $$('.view').forEach((view) => { view.hidden = view.dataset.view !== next; });
    $$('.nav-item[data-space]').forEach((item) => {
      const active = item.dataset.space === next;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });

    const crumb = $('#crumb');
    if (crumb) crumb.textContent = SPACES[next];

    const viewport = $('#viewport');
    if (viewport) viewport.scrollTop = 0;

    closeDrawer({ silent: true });
    closeStagingDrawer();
    syncCartUI();

    if (next === 'bank') { void loadBank(); }
    if (next === 'papers') {
      const route = parsePaperRoute();
      const explicitPaper = Object.prototype.hasOwnProperty.call(options, 'paperId');
      const explicitFolder = Object.prototype.hasOwnProperty.call(options, 'folderId');
      const requestedPaper = explicitPaper ? options.paperId : (route.type === 'paper' ? route.id : '');
      const requestedFolder = explicitFolder ? options.folderId : (route.type === 'folder' ? route.id : null);
      if (!requestedPaper) {
        state.paperGallery.detail = null;
        showPaperGalleryListView();
      }
      void enterPaperGallery(requestedPaper, requestedFolder);
    }
    if (next === 'manage') {
      const tab = options.manageTab ?? (options.fromHash ? parseHashTab() : null) ?? 'smart';
      // 入库页默认进入入口页；只有显式指定卡片（首页快捷入口 data-manage-tab / 深链）才直达。
      const requested = options.smartTab ?? (options.fromHash ? parseHashSmartTab() : null)
        ?? (['entry', 'crop', 'tex'].includes(options.manageTab) ? options.manageTab : null);
      const smartTab = requested ?? 'entry';
      setManageTab(tab, smartTab);
      void loadStagingTrack();
    }
    if (next === 'trash') { void loadTrash(); }
    if (next === 'judge') { void judgeCardsLoad(); }

    if (next === 'settings') {
      refreshEnvironment({ silent: true });
      refreshOllama({ silent: true });
      loadExternalProviders({ silent: true });
    } else {
      closeExternalForm();
    }

    if (!options.fromHash) syncManageHash(next);
    try {
      window.dispatchEvent(new CustomEvent('pb:space', { detail: { space: next, fromHash: options.fromHash === true } }));
    } catch { /* ignore */ }
  }


  const SMART_TABS = ['entry', 'crop', 'tex'];
  /** 入库页三态：入口页（entry）、智能入库卡片（crop）、文件夹扫描 TeX 卡片（tex）。 */
  function resolveManageView(tab, smartTab) {
    const requested = SMART_TABS.includes(tab) ? tab : (SMART_TABS.includes(smartTab) ? smartTab : 'entry');
    return { manageTab: 'smart', smartTab: requested };
  }
  function setManageTab(tab, smartTab) {
    const view = resolveManageView(tab, smartTab);
    state.manageTab = 'smart';
    state.smartTab = view.smartTab;
    const activeKey = view.smartTab;
    $$('[data-manage-panel]').forEach((panel) => { panel.hidden = panel.dataset.managePanel !== activeKey; });
    setSmartTab(view.smartTab);
    if (state.space === 'manage') syncManageHash('manage');
  }


  function syncManageHash(space = state.space) {
    let hash = `#/${space}`;
    if (space === 'manage') {
      const tab = state.smartTab || 'entry';
      hash = tab === 'entry' ? '#/manage/smart' : `#/manage/smart/${tab}`;
    } else if (space === 'papers') {
      if (state.paperGallery.detail?.id) hash = `#/papers/${encodeURIComponent(state.paperGallery.detail.id)}`;
      else if (state.paperGallery.folder) hash = `#/papers/f/${encodeURIComponent(state.paperGallery.folder)}`;
    }
    if (window.location.hash !== hash) window.location.hash = hash;
  }

  /* ------------------------------------------------------------------ */
  /* 智能入库 · 清空当前输入                                              */
  /* ------------------------------------------------------------------ */

  /** 清空当前输入：只清本卡片的输入与运行态，不动已入库题目。 */
  function clearSmartInput(card) {
    if (card === 'tex') {
      if (texState.busy && !window.confirm('正在判重中，清空会中断当前任务，继续？')) return;
      texState.scan = null; texState.uploads = []; texState.file = null;
      texState.segments = []; texState.selected = new Set(); texState.matches = {};
      texState.judgeState = 'idle';
      const dir = $('#tex-dir'); if (dir) dir.value = '';
      const files = $('#tex-files'); if (files) files.value = '';
      const list = $('#tex-file-list'); if (list) list.innerHTML = '<p class="collect-empty-note">还没有文件。</p>';
      const segs = $('#tex-segment-list'); if (segs) segs.innerHTML = '<p class="collect-empty-note">扫描一个目录或上传 .tex 文件后，这里显示每个题段。</p>';
      setText('tex-current-file', '选择左侧一个 TeX 文件');
      setText('tex-current-meta', '扫描后按段预览；判重阈值 0.9');
      const note = $('#tex-source-note'); if (note) note.textContent = '还没有扫描';
      texNotice('');
      const auto = $('#tex-auto-import'); if (auto) auto.disabled = true;
      showToast('已清空当前输入');
      return;
    }
    if (card === 'fast') {
      const activeIntake = JOB?.findActive('intake') || null;
      if ((fastState.busy || activeIntake) && !window.confirm('识别任务进行中，清空会取消当前任务并清空输入，继续？')) return;
      if (activeIntake) JOB.cancelAndDismiss(activeIntake);
      else if (fastState.job?.id) void apiJson(`${API_V2}/intake/jobs/${encodeURIComponent(fastState.job.id)}/cancel`, { method: 'POST' }).catch(() => {});
      fastState.job = null;
      fastState.busy = false;
      fastState.questions = []; fastState.activeId = ''; fastEnsureQuestion();
      fastState.pages = []; fastState.page = 0; fastState.pageCount = 0;
      fastState.pdfData = ''; fastState.pdfToken = ''; fastState.docKey = '';
      fastState.sourceKind = ''; fastState.sourceData = ''; fastState.sourceName = '';
      fastState.deskewCache = new Map(); fastState.pageLoading = false;
      fastState.selectedRegionId = ''; fastState.notice = null;
      const image = $('#fast-page-image'); if (image) image.removeAttribute('src');
      for (const sel of ['#fast-pdf-file', '#fast-image-file']) { const el = $(sel); if (el) el.value = ''; }
      fastRender();
      fastNotice('已清空当前输入');
      showToast('已清空当前输入');
      return;
    }
  }

  /** 入口页：有上次识别/扫描内容时显示「继续上次…」轻量入口。 */
  function updateEntryResume() {
    const fastResume = $('#entry-resume-fast');
    if (fastResume) {
      const label = fastState.sourceName || '';
      const has = Boolean(label || (fastState.pages && fastState.pages.length > 0) || fastState.job);
      fastResume.hidden = !has;
      fastResume.textContent = label ? `继续上次智能入库 · ${label} →` : '继续上次智能入库 →';
    }
    const texResume = $('#entry-resume-tex');
    if (texResume) {
      const has = Boolean(texState.scan || (texState.uploads && texState.uploads.length > 0));
      texResume.hidden = !has;
      const name = texState.file?.rel ?? texState.file?.file ?? '';
      texResume.textContent = name ? `继续上次 TeX 扫描 · ${name} →` : '继续上次 TeX 扫描 →';
    }
  }

  function setSmartTab(tab) {
    const next = ['entry', 'crop', 'tex'].includes(tab) ? tab : 'entry';
    state.smartTab = next;
    const panels = {
      entry: $('#smart-intake-entry'),
      crop: $('#smart-intake-crop-panel'),
      tex: $('#smart-intake-tex-panel'),
    };
    Object.entries(panels).forEach(([key, panel]) => { if (panel) panel.hidden = key !== next; });
    // 外层 manage-panel 同步显隐：从入口页直接切卡片（选文件/选文件夹/返回）时不能只切内层。
    $$('[data-manage-panel]').forEach((panel) => { panel.hidden = panel.dataset.managePanel !== next; });
    const viewRoot = $('[data-view="manage"]');
    if (viewRoot) viewRoot.dataset.smartTab = next;
    if (state.space === 'manage') syncManageHash('manage');
    // 必须在面板显示后初始化：隐藏 DOM 尺寸为 0，会让框选浮层算错位置
    if (next === 'entry') { fastInit(); updateEntryResume(); }
    else if (next === 'tex') initTex();
    else if (next === 'crop') { fastEnter(); window.requestAnimationFrame(() => fastRender()); }
  }

  // 智能入库各卡片在 manage/smart 下运行


  function parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [space] = raw.split('/').filter(Boolean);
    if (LEGACY_MANAGE_SPACES.has(space)) return 'manage';
    return SPACES[space] ? space : 'home';
  }

  /** 精品卷深链：#/papers/<paperId> 或 #/papers/f/<folderId>。 */
  function parsePaperRoute() {
    if (parseHash() !== 'papers') return { type: 'none', id: '' };
    const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    if (parts[1] === 'f' && parts[2]) return { type: 'folder', id: decodeURIComponent(parts[2]) };
    if (parts[1]) return { type: 'paper', id: decodeURIComponent(parts[1]) };
    return { type: 'root', id: '' };
  }

  function parsePaperId() {
    const route = parsePaperRoute();
    return route.type === 'paper' ? route.id : '';
  }

  function parseHashTab() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [space, tab] = raw.split('/').filter(Boolean);
    // 旧深链（#/manage/collect|proof|tex|intake|inbox）统一落到智能入库
    if (LEGACY_MANAGE_SPACES.has(space)) return 'smart';
    if (['tex', 'collect', 'proof', 'inbox', 'intake'].includes(tab)) return 'smart';
    if (tab === undefined) return 'edit'; // 裸 #/manage 对应编辑卡片
    return ['smart', 'edit'].includes(tab) ? tab : null;
  }

  function parseHashSmartTab() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [, tab, sub] = raw.split('/').filter(Boolean);
    if (tab === 'tex') return 'tex';
    if (tab === 'smart' && ['entry', 'crop', 'tex'].includes(sub)) return sub;
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 时钟                                                               */
  /* ------------------------------------------------------------------ */

  function readClockConfig() {
    try {
      const raw = localStorage.getItem(CLOCK_STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        clockState.target = typeof parsed.target === 'string' ? parsed.target : '';
        clockState.start = typeof parsed.start === 'string' ? parsed.start : '';
        clockState.label = typeof parsed.label === 'string' && parsed.label.trim() !== '' ? parsed.label.trim() : '决赛';
        clockState.template = typeof parsed.template === 'string' && parsed.template.trim() !== '' ? parsed.template : clockTemplateDefault;
      }
    } catch { /* ignore */ }
  }

  function saveClockConfig() {
    try { localStorage.setItem(CLOCK_STORE_KEY, JSON.stringify({ target: clockState.target, start: clockState.start, label: clockState.label, template: clockState.template })); } catch { /* ignore */ }
  }

  function clockRemaining() {
    const target = new Date(clockState.target);
    if (clockState.target === '' || Number.isNaN(target.getTime())) return null;
    const diff = target.getTime() - Date.now();
    const safe = Math.max(0, diff);
    return {
      target,
      diff,
      days: Math.floor(safe / 86400000),
      hours: Math.floor((safe % 86400000) / 3600000),
      minutes: Math.floor((safe % 3600000) / 60000),
      seconds: Math.floor((safe % 60000) / 1000)
    };
  }

  function clockCountdownText() {
    if (clockState.target === '') return '未设置';
    const remain = clockRemaining();
    if (remain === null) return '日期无效';
    if (remain.diff <= 0) return `「${clockState.label}」已结束`;
    return String(clockState.template || clockTemplateDefault).replace(/\{(label|days|hours|minutes|seconds)\}/g, (_, key) => {
      if (key === 'label') return clockState.label;
      if (key === 'hours') return String(remain.hours).padStart(2, '0');
      if (key === 'minutes') return String(remain.minutes).padStart(2, '0');
      if (key === 'seconds') return String(remain.seconds).padStart(2, '0');
      return String(remain[key] ?? '');
    });
  }

  function clockLocalNow() {
    return clockLocalAt(new Date());
  }

  function clockLocalAt(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function clockProgress() {
    const remain = clockRemaining();
    if (remain === null || remain.target.getTime() <= 0) return null;
    let start = clockState.start ? new Date(clockState.start) : null;
    if (!start || Number.isNaN(start.getTime()) || start.getTime() >= remain.target.getTime()) {
      // 参考倒计时页：没有起始时间时按目标前 1 天兜底。
      start = new Date(remain.target.getTime() - 86400000);
    }
    const total = remain.target.getTime() - start.getTime();
    const elapsed = Date.now() - start.getTime();
    const ratio = Math.max(0, Math.min(1, elapsed / Math.max(1, total)));
    const totalHint = total >= 86400000 ? `${(total / 86400000).toFixed(1)} 天` : `${(total / 3600000).toFixed(1)} 小时`;
    return { percent: Number((ratio * 100).toFixed(1)), totalHint };
  }

  function randomClockQuote() {
    const text = CLOCK_QUOTES[Math.floor(Math.random() * CLOCK_QUOTES.length)];
    const node = document.getElementById('clock-quote');
    if (node) {
      node.textContent = `大瓜告诉你：${text}`;
      node.classList.remove('is-swapping'); void node.offsetWidth; node.classList.add('is-swapping');
      window.setTimeout(() => node.classList.remove('is-swapping'), 600);
    }
  }

  function clockBlessing(x, y) {
    const overlay = document.getElementById('clock-overlay'); if (!overlay) return;
    const text = document.createElement('div');
    text.className = 'clock-blessing';
    text.textContent = `大瓜祝你：${CLOCK_BLESSINGS[Math.floor(Math.random() * CLOCK_BLESSINGS.length)]}`;
    text.style.left = `${x}px`; text.style.top = `${y}px`;
    document.body.appendChild(text);
    window.setTimeout(() => text.remove(), 1900);
    for (let index = 0; index < 12; index += 1) {
      const spark = document.createElement('span');
      spark.className = 'clock-spark';
      spark.style.left = `${x}px`; spark.style.top = `${y}px`;
      const angle = (Math.PI * 2 * index) / 12;
      const distance = 28 + Math.random() * 55;
      spark.style.setProperty('--dx', `${Math.cos(angle) * distance}px`);
      spark.style.setProperty('--dy', `${Math.sin(angle) * distance}px`);
      spark.style.background = index % 2 === 0 ? 'var(--accent)' : 'var(--ok, #2f9d72)';
      document.body.appendChild(spark);
      window.setTimeout(() => spark.remove(), 950);
    }
  }

  function updateClockOverlay() {
    if (!clockState.open) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    [['fh1', hh[0]], ['fh2', hh[1]], ['fm1', mm[0]], ['fm2', mm[1]]].forEach(([id, digit]) => {
      const node = document.getElementById(id); if (node) node.textContent = digit;
    });
    const date = document.getElementById('clock-date');
    if (date) {
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
      date.textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${weekdays[now.getDay()]}`;
    }
    const value = document.getElementById('clock-countdown-value'); if (value) value.textContent = clockCountdownText();
    const label = document.getElementById('clock-countdown-label'); if (label) label.textContent = clockState.label ? `目标：${clockState.label}` : '倒计时';
    const progress = clockProgress();
    const wrap = document.getElementById('clock-progress-wrap');
    if (wrap) wrap.hidden = progress === null;
    if (progress !== null) {
      const fill = document.getElementById('clock-progress-fill'); if (fill) fill.style.width = `${progress.percent.toFixed(2)}%`;
      const text = document.getElementById('clock-progress-value'); if (text) text.textContent = `${progress.percent.toFixed(1)}%`;
      const track = document.getElementById('clock-progress-track'); if (track) track.setAttribute('aria-valuenow', String(progress.percent));
      const hint = document.getElementById('clock-total-hint'); if (hint) hint.textContent = `总时长 ${progress.totalHint}`;
    }
    const overlay = document.getElementById('clock-overlay');
    const remain = clockRemaining();
    const finished = remain !== null && remain.diff <= 0;
    if (overlay) overlay.classList.toggle('is-finished', finished);
    if (finished && !clockState.finishedNotified) {
      clockState.finishedNotified = true;
      showToast(`「${clockState.label}」倒计时结束`);
      clockBlessing(window.innerWidth / 2, window.innerHeight / 2);
    }
    const poem = POEMS[poemIndex % POEMS.length];
    if (poem) {
      const title = document.getElementById('clock-calm-title'); if (title) title.textContent = poem.title;
      const line1 = document.getElementById('clock-calm-line-1'); if (line1) line1.textContent = poem.lines[0] ?? '';
      const line2 = document.getElementById('clock-calm-line-2'); if (line2) line2.textContent = poem.lines[1] ?? '';
    }
  }

  function openClock() {
    const overlay = document.getElementById('clock-overlay');
    if (!overlay) return;
    clockState.open = true;
    overlay.hidden = false;
    document.body.classList.add('clock-open');
    const config = document.getElementById('clock-config'); if (config) config.hidden = true;
    const input = document.getElementById('clock-config-target'); if (input) input.value = clockState.target;
    const start = document.getElementById('clock-config-start'); if (start) start.value = clockState.start;
    const template = document.getElementById('clock-config-template'); if (template) template.value = clockState.template;
    const label = document.getElementById('clock-config-label'); if (label) label.value = clockState.label;
    if (clockState.target !== '' && clockState.start === '') {
      const target = new Date(clockState.target);
      if (!Number.isNaN(target.getTime()) && target.getTime() > Date.now()) {
        clockState.start = clockLocalNow(); saveClockConfig();
      }
    }
    clockState.finishedNotified = false;
    updateClockOverlay();
    randomClockQuote();
    document.getElementById('clock-close')?.focus();
  }

  function closeClock() {
    const overlay = document.getElementById('clock-overlay'); if (!overlay) return;
    clockState.open = false; overlay.hidden = true; document.body.classList.remove('clock-open');
    document.getElementById('home-clock')?.focus();
  }

  function tickClock() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const pairs = [['ch1', hh[0]], ['ch2', hh[1]], ['cm1', mm[0]], ['cm2', mm[1]]];

    pairs.forEach(([id, digit]) => {
      const center = $(`#${id} .digit-center`);
      if (!center || center.textContent === digit) return;
      center.textContent = digit;
      center.classList.add('is-flipping');
      window.setTimeout(() => center.classList.remove('is-flipping'), 220);
    });

    const greeting = $('#greeting');
    if (greeting) greeting.textContent = greetingOf(now.getHours());

    const date = $('#home-clock-date');
    if (date) {
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
      date.textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${weekdays[now.getDay()]}`;
    }
    updateClockOverlay();
  }

  /* ------------------------------------------------------------------ */
  /* 题库                                                               */
  /* ------------------------------------------------------------------ */

  function figuresOfItem(item) {
    if (Array.isArray(item?.assets) && item.assets.length > 0) {
      return item.assets.filter((entry) => entry && typeof entry.file === 'string' && entry.file !== '');
    }
    return (Array.isArray(item?.figs) ? item.figs : [])
      .filter((file) => typeof file === 'string' && file !== '')
      .map((file) => ({ file, widthCm: null }));
  }

  // 替换题图后给同一 URL 换版本号，绕开 asset 路由的 60s 缓存（否则预览仍显示旧图）。
  const figureVersion = new Map();
  function bumpFigureVersion(item, file, scope) {
    const pathValue = scope === 'drafts' && item?.assetRoot
      ? `${item.assetRoot}/${file}`
      : `${item.id}/${file}`;
    figureVersion.set(`${scope}:${pathValue}`, String(Date.now()));
  }

  function figureUrl(item, entry) {
    // 默认仍走 bank（题库页行为逐字不变）；一键入库的草稿图在 drafts/<draftId>/fig/ 下，
    // 由 item.assetScope='drafts' + item.assetRoot=<draftId> 显式指定，避免固定 scope=bank 导致 404。
    const scope = item?.assetScope === 'staging' ? 'staging' : (item?.assetScope === 'drafts' ? 'drafts' : 'bank');
    const file = String(entry?.file ?? '');
    const pathValue = (scope === 'drafts' || scope === 'staging') && item?.assetRoot
      ? `${item.assetRoot}/${file}`
      : `${item.id}/${file}`;
    const params = new URLSearchParams({ scope, path: pathValue });
    if (SESSION_ID !== '') params.set('sessionId', SESSION_ID);
    const version = figureVersion.get(`${scope}:${pathValue}`);
    if (version) params.set('v', version);
    return `${API_PREFIX}/asset?${params.toString()}`;
  }

  const mathRenderCache = new Map();
  function renderMathHtml(source, display = false) {
    // 数学片段里混进来的 `$` 是排版/表格残留；KaTeX 会把它们当成新的数学定界符。
    const text = String(source ?? '').trim().replace(/\$/g, '');
    const cacheKey = `${display ? 'd' : 'i'}:${text}`;
    const cached = mathRenderCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const remember = (html) => { if (mathRenderCache.size > 600) mathRenderCache.clear(); mathRenderCache.set(cacheKey, html); return html; };
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        return remember(window.katex.renderToString(text, {
          displayMode: display,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
          output: 'html'
        }));
      } catch { /* 退回纯文本 */ }
    }
    return remember(`<code class="q-math-fallback">${escapeHtml(text)}</code>`);
  }

  function renderInlineHtml(source) {
    const tokens = [];
    const withTokens = String(source ?? '').replace(/\$([^$\n]+?)\$/g, (_whole, math) => {
      tokens.push(math);
      return `\u0001${tokens.length - 1}\u0001`;
    });
    let html = escapeHtml(withTokens)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s（(])_([^_]+)_(?=[\s）)，。；：！？.,;:!?]|$)/g, '$1<em>$2</em>');
    html = html.replace(/\u0001(\d+)\u0001/g, (_whole, index) => renderMathHtml(tokens[Number(index)], false));
    html = html.replace(/@@TIKZ:([A-Za-z0-9+/=]+)@@/g, (_whole, code) => `<tikz-figure data-code="${code}"></tikz-figure>`);
    return html;
  }

  function renderMarkdownBlocks(source) {
    // Windows 换行会在行的末尾留下 \r；`(.*)$` 匹配不到它，会把 match 变成 null。
    const blocks = String(source ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
    return blocks.map((block) => {
      const text = block.trim();
      if (text === '') return '';

      const display = /^\$\$([\s\S]*)\$\$$/.exec(text);
      if (display !== null) {
        return `<div class="q-math-display">${renderMathHtml(display[1], true)}</div>`;
      }

      const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
      const enumMatches = lines.map((line) => /^(\s*)（([0-9]+|[a-zA-Z]+)）\s*(.*)$/.exec(line));
      if (enumMatches.every(Boolean)) {
        return lines.map((line, index) => {
          const match = enumMatches[index];
          const level = Math.min(4, Math.floor(match[1].length / 2) + 1);
          return `<div class="q-card-li q-card-li--level${level}"><span class="q-card-li-no">（${match[2]}）</span><span>${renderInlineHtml(match[3])}</span></div>`;
        }).join('');
      }
      if (lines.length > 1 && lines.every((line) => /^\s*\d+\.\s+/.test(line))) {
        return lines.map((line) => {
          const match = /^\s*(\d+)\.\s+(.*)$/.exec(line);
          return `<div class="q-card-li"><span class="q-card-li-no">${match[1]}.</span><span>${renderInlineHtml(match[2])}</span></div>`;
        }).join('');
      }

      if (lines.length > 1 && lines.every((line) => /^\s*[-*]\s+/.test(line))) {
        return lines.map((line) => {
          const match = /^\s*[-*]\s+(.*)$/.exec(line);
          return `<div class="q-card-li"><span class="q-card-li-no">•</span><span>${renderInlineHtml(match[1])}</span></div>`;
        }).join('');
      }

      if (lines.length >= 2 && lines.every((line) => /^\|.*\|$/.test(line.trim()))) {
        const rows = lines
          .filter((line) => !/^\|?\s*:?-{3,}/.test(line.trim()))
          .map((line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => renderInlineHtml(cell.trim())));
        if (rows.length > 0) {
          return `<div class="q-table-wrap"><table class="q-table">${rows.map((cells, row) => `<tr>${cells.map((cell) => row === 0 ? `<th>${cell}</th>` : `<td>${cell}</td>`).join('')}</tr>`).join('')}</table></div>`;
        }
      }

      let html = '';
      lines.forEach((line, index) => {
        const clean = line.replace(/[ \t]+$/, '');
        if (index > 0) html += '<br>';
        html += renderInlineHtml(clean);
      });
      return `<p class="q-card-p">${html}</p>`;
    }).join('');
  }

  /* ------------------------------------------------------------------ */
  /* 编辑页 · 预览图 ↔ GuaTeX 源码 双向定位                              */
  /*                                                                    */
  // 与 gua-markdown.js:markFigureAlignments 完全同口径：同一个正则、同一套计数。
  // 预览里第 N 张图（［图 N|align|width］）就是源码里第 N 个 \includegraphics。
  // 这里记录每个图的精确位置，供对齐/缩放按钮改写源码。
  const FIG_ALIGN_ENV_RE = /\\(begin|end)\{(center|flushright|flushleft)\}|\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;

  /** 扫描 tex，返回每张图的源码位置信息（0 基 index，与预览 token 序号 -1 对齐）。 */
  function figureSourceMap(tex) {
    const text = String(tex ?? '');
    const re = new RegExp(FIG_ALIGN_ENV_RE.source, 'g');
    const stack = [];
    const figures = [];
    let match;
    while ((match = re.exec(text)) !== null) {
      if (match[1] === 'begin') {
        stack.push({ env: match[2], start: match.index, end: re.lastIndex, figs: [] });
      } else if (match[1] === 'end') {
        // 同名环境出栈，并把 \end{} 的位置回填给这一环境里的所有图（支持一环境多图）
        let at = -1;
        for (let i = stack.length - 1; i >= 0; i -= 1) { if (stack[i].env === match[2]) { at = i; break; } }
        if (at >= 0) {
          const frame = stack[at];
          for (const fig of frame.figs) { fig.envEndStart = match.index; fig.envEndEnd = re.lastIndex; }
          stack.splice(at, 1);
        }
      } else {
        const wrap = stack.length > 0 ? stack[stack.length - 1] : null;
        const args = match[3] ?? '';
        const widthMatch = /(?:^|,)\s*width\s*=\s*([^,\]]+)/.exec(args);
        const fig = {
          index: figures.length,
          imgStart: match.index,
          imgEnd: re.lastIndex,
          argsStart: match.index + '\\includegraphics'.length,
          hasOptions: /^\[/.test(match[0].slice('\\includegraphics'.length)),
          widthRaw: '',
          widthValueStart: -1,
          envName: wrap ? wrap.env : '',
          envBeginStart: wrap ? wrap.start : -1,
          envBeginEnd: wrap ? wrap.end : -1,
          envEndStart: -1,
          envEndEnd: -1
        };
        if (widthMatch) {
          fig.widthRaw = widthMatch[1].trim();
          fig.widthValueStart = fig.argsStart + 1 + widthMatch.index + widthMatch[0].lastIndexOf(fig.widthRaw);
        }
        figures.push(fig);
        if (wrap) wrap.figs.push(fig);
      }
    }
    return figures;
  }

  /** 源码里是否是可安全改写的绝对 cm 宽度（相对单位 \textwidth 等返回 false）。 */
  function figureWidthEditable(widthRaw) {
    const value = String(widthRaw ?? '').trim();
    return /^\d+(?:\.\d+)?\s*cm$/i.test(value);
  }

  /** 把第 index 张图的外层环境改成 env；裸图则包一层目标环境。 */
  function setFigureAlign(tex, index, env) {
    if (!['center', 'flushright', 'flushleft'].includes(env)) return tex;
    const fig = figureSourceMap(tex)[index];
    if (!fig) return tex;
    const text = String(tex);
    const oldEnv = fig.envName;
    if (oldEnv === env) return tex;
    if (!oldEnv) {
      // 裸图：图块前后各加 begin/end（保留图的原有缩进与内容）
      const before = text.slice(0, fig.imgStart);
      const after = text.slice(fig.imgEnd);
      return `${before}\\begin{${env}}\n${text.slice(fig.imgStart, fig.imgEnd)}\n\\end{${env}}\n${after}`;
    }
    // 有环境：只替换这对 begin/end（按位置倒序替换，避免下标漂移）
    let out = text;
    out = out.slice(0, fig.envEndStart) + `\\end{${env}}` + out.slice(fig.envEndEnd);
    out = out.slice(0, fig.envBeginStart) + `\\begin{${env}}` + out.slice(fig.envBeginEnd);
    return out;
  }

  /** 把第 index 张图的 width 改成 `${cm}cm`；无 width 则在选项里插入。 */
  function setFigureWidth(tex, index, cm) {
    const fig = figureSourceMap(tex)[index];
    if (!fig) return tex;
    const value = `${Number(cm).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}cm`;
    const text = String(tex);
    if (fig.widthRaw && fig.widthValueStart >= 0) {
      // 替换已有的 width=... 值（仅这一段）
      return text.slice(0, fig.widthValueStart) + value + text.slice(fig.widthValueStart + fig.widthRaw.length);
    }
    // 无 width：写入选项。有 [...] 则前置插入，无则新建 []。
    if (fig.hasOptions) {
      return text.slice(0, fig.argsStart + 1) + `width=${value},` + text.slice(fig.argsStart + 1);
    }
    const afterInclude = fig.imgStart + '\\includegraphics'.length;
    return text.slice(0, afterInclude) + `[width=${value}]` + text.slice(afterInclude);
  }

  /** 把源码改写函数的结果写回 #wb-tex，并走统一的 input 流程（标脏 + 重渲染预览）。 */
  function applyFigureTexEdit(nextTex, message) {
    const textarea = $('#wb-tex');
    if (!textarea || textarea.disabled) return;
    if (nextTex === textarea.value) return;
    textarea.value = nextTex;
    workbenchTexInput();
    if (message) showToast(message);
  }

  /** 点击「左/中/右」对齐按钮：改源码里这张图的外层环境。 */
  function applyFigureAlign(index, env) {
    const tex = String(workbenchState.source.tex ?? $('#wb-tex')?.value ?? '');
    const label = { flushleft: '左对齐', center: '居中', flushright: '右对齐' }[env] ?? env;
    applyFigureTexEdit(setFigureAlign(tex, index, env), `图 ${index + 1} 已设为${label}`);
  }

  /** 拖拽状态（模块级，避免重渲染时丢失）。 */
  const figResize = { active: false, index: -1, corner: '', startX: 0, startPx: 0, startCm: 0, block: null };

  /** 四角等比缩放：以拖动起点时图的渲染宽度与源码 cm 为基准，水平位移线性换算。 */
  function beginFigureResize(event) {
    const handle = event.target.closest('[data-fig-resize]');
    if (!handle) return;
    event.preventDefault();
    event.stopPropagation();
    const block = handle.closest('.q-fig-block--editable');
    const img = block?.querySelector('.q-fig img');
    if (!block || !img) return;
    const index = Number(handle.dataset.figIndex ?? -1);
    const fig = figureSourceMap(workbenchState.source.tex ?? $('#wb-tex')?.value ?? '')[index];
    if (!fig) return;
    // 相对单位（\textwidth 等）交给用户手改，避免算错
    if (fig.widthRaw && !figureWidthEditable(fig.widthRaw)) {
      showToast(`图 ${index + 1} 用的是相对宽度 ${fig.widthRaw}，请到源码手动改`);
      return;
    }
    const startCm = fig.widthRaw ? parseFloat(fig.widthRaw) : 0;
    const startPx = img.getBoundingClientRect().width;
    if (!startPx || !startCm) { showToast(`图 ${index + 1} 无法缩放：请先设置 cm 宽度`); return; }
    figResize.active = true;
    figResize.index = index;
    figResize.corner = handle.dataset.figResize;
    figResize.startX = event.clientX;
    figResize.startPx = startPx;
    figResize.startCm = startCm;
    figResize.block = block;
    block.classList.add('is-resizing');
    window.addEventListener('pointermove', moveFigureResize);
    window.addEventListener('pointerup', endFigureResize, { once: true });
  }

  function moveFigureResize(event) {
    if (!figResize.active || !figResize.block) return;
    event.preventDefault();
    const img = figResize.block.querySelector('.q-fig img');
    if (!img) return;
    const dx = event.clientX - figResize.startX;
    const isLeft = figResize.corner === 'nw' || figResize.corner === 'sw';
    const delta = isLeft ? -dx : dx; // 左边缘向左拖(dx<0)→放大；右边缘向右拖(dx>0)→放大
    const targetPx = Math.max(20, figResize.startPx + delta);
    // 拖动时只按像素连续缩放预览（等比：只改 width，height 由 CSS auto 跟随）；
    // cm 值按起点比例换算，松手后一次性写回源码、触发正式重渲染。
    img.style.width = `${targetPx}px`;
    const cm = Math.min(15.6, Math.max(0.5, Math.round((figResize.startCm * targetPx / figResize.startPx) * 10) / 10));
    figResize.lastCm = cm;
  }

  function endFigureResize() {
    window.removeEventListener('pointermove', moveFigureResize);
    if (!figResize.active) return;
    const cm = figResize.lastCm;
    const index = figResize.index;
    const block = figResize.block;
    if (block) { block.classList.remove('is-resizing'); const img = block.querySelector('.q-fig img'); if (img) img.style.width = ''; }
    figResize.active = false; figResize.block = null; figResize.lastCm = 0;
    if (!cm || cm === figResize.startCm) return;
    const tex = String(workbenchState.source.tex ?? $('#wb-tex')?.value ?? '');
    applyFigureTexEdit(setFigureWidth(tex, index, cm), `图 ${index + 1} 宽度已设为 ${cm}cm`);
  }

  function figureWidthStyle(rawWidth, entry) {
    let value = String(rawWidth ?? '').trim();
    if (value === '') value = String(entry?.widthCm ?? '').trim();
    if (value === '') return '';
    const fraction = /^([\d.]+)\s*\\(?:textwidth|linewidth)$/.exec(value);
    if (fraction) {
      const ratio = Number(fraction[1]);
      return ratio > 0 ? `width:${Math.round(ratio * 100)}%;max-width:100%` : '';
    }
    if (/^[\d.]+$/.test(value)) value = `${value}cm`;
    if (!/^(?:[\d.]+(?:cm|mm|in|pt|px|%)|auto)$/.test(value)) return '';
    // 0/负宽度会把题图压成不可见（历史上 index 把 null 串成了 widthCm: 0）——按"未标宽度"处理
    if (value !== 'auto' && !(parseFloat(value) > 0)) return '';
    return `width:${value};max-width:100%`;
  }

  function renderFigure(item, entry, order, inline, alignOverride = '', widthOverride = '', interactive = false) {
    const url = figureUrl(item, entry);
    const widthStyle = figureWidthStyle(widthOverride, entry);
    const candidate = alignOverride || entry.align;
    const align = ['center', 'flushright', 'flushleft'].includes(candidate) ? candidate : 'flushleft';
    const margin = align === 'flushright' ? '0 0 0 auto' : (align === 'flushleft' ? '0 auto 0 0' : '0 auto');
    const title = `图 ${order + 1}${widthStyle ? ` · ${widthStyle.replace(/^width:|;.*$/g, '')}` : ''} · ${align}`;
    if (inline) {
      return `<a class="q-fig q-fig--inline" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" title="${escapeHtml(title)}"><img src="${escapeHtml(url)}" alt="图 ${order + 1}" loading="lazy"${widthStyle ? ` style="${widthStyle}"` : ''}></a>`;
    }
    // 固定宽度容器负责尺寸和对齐；图片只负责填满容器。
    const wrapperStyle = `${widthStyle || 'width:fit-content'};display:block;max-width:100%;margin:${margin}`;
    if (!interactive) {
      return `<div class="q-fig-block q-fig-block--${align}" style="${wrapperStyle}"><a class="q-fig" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" title="${escapeHtml(title)}"><img src="${escapeHtml(url)}" alt="图 ${order + 1}" loading="lazy"></a></div>`;
    }
    // 编辑页预览：包一层可交互壳；点 <img> 仍走 <a> 新开标签看大图，
    // 工具条按钮与四角手柄独立命中（各自 stopPropagation），互不干扰。
    const tools = `
      <div class="q-fig-tools" role="group" aria-label="图 ${order + 1} 对齐">
        <button type="button" data-fig-align="flushleft" data-fig-index="${order}" title="左对齐（flushleft）" aria-label="左对齐">左</button>
        <button type="button" data-fig-align="center" data-fig-index="${order}" title="居中（center）" aria-label="居中">中</button>
        <button type="button" data-fig-align="flushright" data-fig-index="${order}" title="右对齐（flushright）" aria-label="右对齐">右</button>
        <button type="button" data-fig-replace="${order}" title="替换这张图（上传 / PDF / 粘贴 + 框选）" aria-label="替换图片">换</button>
      </div>`;
    const handles = ['nw', 'ne', 'sw', 'se'].map((corner) => `<span class="q-fig-handle q-fig-handle--${corner}" data-fig-resize="${corner}" data-fig-index="${order}" title="拖动等比缩放"></span>`).join('');
    return `<div class="q-fig-block q-fig-block--${align} q-fig-block--editable" data-fig-index="${order}" style="${wrapperStyle}">${tools}<a class="q-fig" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" title="${escapeHtml(title)}"><img src="${escapeHtml(url)}" alt="图 ${order + 1}" loading="lazy"></a>${handles}</div>`;
  }

  function renderWithFigures(source, item, inline = false, interactive = false) {
    const figs = figuresOfItem(item);
    const text = String(source ?? '');
    const token = /［图 (\d+)(?:\|([^|］]*))?(?:\|([^］]*))?］/g;
    let html = '';
    let last = 0;
    let match;
    while ((match = token.exec(text)) !== null) {
      html += renderMarkdownBlocks(text.slice(last, match.index));
      const order = Number(match[1]) - 1;
      const entry = figs[order];
      const align = ['center', 'flushright', 'flushleft'].includes(match[2]) ? match[2] : 'flushleft';
      const width = String(match[3] ?? '').trim();
      html += entry === undefined
        ? `<span class="q-chip q-chip--bad">图 ${order + 1} 缺失</span>`
        : renderFigure(item, entry, order, inline, align, width, interactive);
      last = token.lastIndex;
    }
    html += renderMarkdownBlocks(text.slice(last));
    return html;
  }

  /* ------------------------------------------------------------------ */
  /* 编辑页 · 替换题图                                                    */
  /*                                                                    */
  // 「换」按钮打开本模块：借用快速入库的整页框选面板（同一批 DOM、同一套
  // 上传/多页矫正/框选/自动裁边逻辑），确认才把裁出的 PNG 覆盖到目标 fig 文件，
  // 并按新图重算 widthCm 写回源码。取消 / 关闭只归还面板，不动题库、不动 tex。
  const figReplaceState = {
    open: false,
    mode: 'replace',    // replace = 编辑页换图；test = 工具箱「版面分析测试」测试模式（不写回）
    testEngine: 'split', // 测试模式引擎：split = 最新算法（P0+拆分，默认）；current = 原算法（v1）
    lastTestResult: null,
    index: -1,          // 目标图在 figureSourceMap / figuresOfItem 里的序号
    itemId: '',
    file: '',           // meta.assets[].file，形如 fig/q1.png
    scope: 'bank',      // bank | drafts
    assetRoot: '',      // drafts 时的目录
    shellHome: null,    // 换图模态借用 .fastintake-shell 前的原父节点
    shellNext: null,    // 原位置的后继兄弟（归位锚点）
    analyzed: false,
    denoise: 'off',     // 版面分析降噪档位：off | light | strong
    saved: null,        // 借用前 fastState 快照，关闭时归还（避免污染快速入库队列）
    token: 0,           // 每次打开递增；async 在 await 后校验，防止关闭后写坏用户队列
    originalPages: new Map() // 导入原样快照（矫正后、分析前），key=page.index；只回退图像，不动框
  };

  function figReplaceDenoiseLabel(level) {
    return level === 'strong' ? '强（中值+背景增白）' : level === 'light' ? '轻（中值去散点）' : '关';
  }

  // 异步守卫：仅在换图模态打开时（-1 表示非换图场景，恒不拦截）判定失效。
  // 关闭模态会递增 token，令所有在途 await 回调静默退出，避免写坏已归还的用户队列。
  function figReplaceToken() { return figReplaceState.open ? figReplaceState.token : -1; }
  function figReplaceStale(token) {
    return token >= 0 && (!figReplaceState.open || token !== figReplaceState.token);
  }

  /** 导入完成（矫正后、分析前）记一页原样快照，供「恢复原图」一键回退图像。 */
  function figReplaceCaptureOriginal(page) {
    if (!figReplaceState.open || !page || typeof page.data !== 'string' || page.data === '') return;
    // 只在首次见到该页时记录；切换/重复矫正都不覆盖，保证「原样」基准稳定。
    if (figReplaceState.originalPages.has(page.index)) return;
    figReplaceState.originalPages.set(page.index, {
      data: page.data,
      width: page.width,
      height: page.height,
      deskewed: page.deskewed,
      deskewFailed: page.deskewFailed,
      rotation: page.rotation
    });
  }

  /** 恢复原图：只把当前页图像恢复到导入原样，候选框/裁边结果/选中态一律不动。 */
  function figReplaceRestoreOriginal() {
    const page = fastState.pages[fastState.page];
    const snap = figReplaceState.originalPages.get(fastState.page);
    if (!page || !snap) { figReplaceHint('当前页没有可恢复的导入原图', true); return; }
    Object.assign(page, {
      data: snap.data, width: snap.width, height: snap.height,
      deskewed: snap.deskewed, deskewFailed: snap.deskewFailed,
      rotation: snap.rotation
    });
    // 让 deskewCache 与恢复后的图一致，避免切页回来又变回分析后的图。
    const key = `${fastState.docKey || 'none'}#${page.index}`;
    fastState.deskewCache.set(key, {
      data: snap.data, width: snap.width, height: snap.height,
      rotation: snap.rotation, deskewFailed: snap.deskewFailed
    });
    figReplaceState.analyzed = false;
    fastRender();
    fastSaveQueue();
    figReplaceHint('已恢复导入原图（候选框与裁边结果保留）');
  }

  /** 备份/恢复 fastState：换图会借用它做框选，不能清掉用户已有的整页框选输入与框选。 */
  function figReplaceBackupFast() {
    figReplaceState.saved = {
      pages: fastState.pages, page: fastState.page, pageCount: fastState.pageCount,
      pdfData: fastState.pdfData, pdfToken: fastState.pdfToken, docKey: fastState.docKey,
      sourceKind: fastState.sourceKind, sourceData: fastState.sourceData,
      deskewCache: new Map(fastState.deskewCache), pageLoading: fastState.pageLoading,
      mode: fastState.mode, pan: fastState.pan, sourceName: fastState.sourceName, zoom: fastState.zoom,
      questions: fastState.questions, activeId: fastState.activeId, busy: fastState.busy,
      job: fastState.job, notice: fastState.notice, drag: fastState.drag, boxDrag: fastState.boxDrag,
      selectedRegionId: fastState.selectedRegionId, textTab: fastState.textTab, solve: fastState.solve
    };
    // 清空到一个干净画板，避免 fastImport* 弹出"清空框选"确认、也避免误改用户输入。
    Object.assign(fastState, {
      pages: [], page: 0, pageCount: 0, pdfData: '', pdfToken: '', docKey: '',
      sourceKind: '', sourceData: '',
      deskewCache: new Map(), pageLoading: false, mode: 'draw', pan: null,
      sourceName: '', zoom: 1, questions: [], activeId: '', busy: false,
      job: null, notice: null, drag: null, boxDrag: null, selectedRegionId: '', textTab: 'ocr', solve: null
    });
  }

  function figReplaceRestoreFast() {
    const saved = figReplaceState.saved;
    if (!saved) return;
    Object.assign(fastState, saved);
    figReplaceState.saved = null;
  }

  const FIG_REPLACE_CM_FLOOR = 1;

  function figReplaceTargetLabel() {
    const node = $('#fig-replace-target');
    if (node) node.textContent = `图 ${figReplaceState.index + 1}`;
  }

  function figReplaceHint(text, error = false) {
    const node = $('#fig-replace-state');
    if (!node) return;
    node.textContent = String(text);
    node.classList.toggle('is-bad', error === true);
  }

  /** 换图 / 版面测试两种模式共用同一套弹窗 DOM，这里只切换可见控件与文案。 */
  function layoutTestSetChrome(isTest) {
    const modal = $('#fig-replace-modal');
    if (modal) modal.classList.toggle('is-layout-test', isTest === true);
    const engineWrap = $('#layout-test-engine-wrap'); if (engineWrap) engineWrap.hidden = isTest !== true;
    const denoiseWrap = $('#fig-replace-denoise-wrap'); if (denoiseWrap) denoiseWrap.hidden = isTest === true;
    const restore = $('#fig-replace-restore'); if (restore) restore.hidden = isTest === true;
    const confirm = $('#fig-replace-confirm'); if (confirm) confirm.hidden = isTest === true;
    const exportBtn = $('#layout-test-export'); if (exportBtn) exportBtn.hidden = isTest !== true;
    const prefix = $('#fig-replace-title-prefix'); if (prefix) prefix.textContent = isTest === true ? '版面分析测试 · ' : '替换图片 · ';
    const cancel = $('#fig-replace-cancel'); if (cancel) cancel.textContent = isTest === true ? '关闭' : '取消';
    const note = $('#fig-replace-foot-note');
    if (note) note.textContent = isTest === true
      ? '测试模式只读：不写回题库、不改动题图；关闭即恢复'
      : '只有点“确认替换”才会覆盖原图；取消 / 关闭不改动题库';
    const analyzeBtn = $('#fig-replace-analyze');
    if (analyzeBtn) analyzeBtn.textContent = isTest === true ? '开始分析' : '自动分析版面';
    if (isTest === true) {
      const sel = $('#layout-test-engine'); if (sel) sel.value = figReplaceState.testEngine;
      const hint = $('#fig-replace-hint');
      if (hint) hint.textContent = '测试模式：降噪固定关；切换引擎自动重跑；候选框只用于查看坐标，不裁切';
    } else {
      const hint = $('#fig-replace-hint');
      if (hint) hint.textContent = '可直接拖框；或点“自动分析版面”生成候选框，框可点选、拖动、缩放';
    }
  }

  /** 测试模式引擎显示名（与后端白名单 split / p0 / current 对应）。 */
  function layoutTestEngineLabel(engine) {
    if (engine === 'current') return '原算法（v1）';
    if (engine === 'p0') return '候选 P0';
    return '最新算法（P0 + 拆分）';
  }

  /** 测试模式「导出 JSON」：只导出本次分析结果（无图片 base64）。 */
  function layoutTestExportJson() {
    const res = figReplaceState.lastTestResult;
    if (!res) { figReplaceHint('还没有可导出的分析结果', true); return; }
    const payload = {
      engine: res.engine,
      elapsedMs: res.elapsedMs,
      size: res.size,
      text_h: res.textH,
      rotation: res.rotation,
      text: res.text,
      figures: res.figures
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    a.href = url; a.download = `layout-test_${res.engine}_${stamp}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function figReplaceSyncButtons() {
    const q = fastActiveQuestion();
    const regions = q ? (q.regions ?? []) : [];
    const region = figReplaceRegion();
    const ready = Boolean(region?.autoTrim?.data);
    const analyze = $('#fig-replace-analyze');
    const confirm = $('#fig-replace-confirm');
    if (analyze) analyze.disabled = !fastPageData() || fastState.busy;
    const restore = $('#fig-replace-restore');
    if (restore) restore.disabled = !figReplaceState.originalPages.has(fastState.page) || fastState.busy;
    if (confirm) confirm.disabled = !ready || fastState.busy;
    const exportBtn = $('#layout-test-export');
    if (exportBtn) exportBtn.disabled = !figReplaceState.lastTestResult || fastState.busy;
    const clear = $('#fig-replace-clear-regions');
    if (clear) clear.disabled = regions.length === 0 || fastState.busy;
    figReplaceRenderRegionList();
  }

  /** 左侧候选框列表：查看 / 选中 / 删除，与图上框、右侧队列共用同一份 regions。 */
  function figReplaceRenderRegionList() {
    const wrap = $('#fig-replace-regions');
    const list = $('#fig-replace-regions-list');
    if (!wrap || !list) return;
    const q = fastActiveQuestion();
    const regions = q ? (q.regions ?? []) : [];
    const count = $('#fig-replace-regions-count');
    if (count) count.textContent = `${regions.length} 个`;
    const isTest = figReplaceState.mode === 'test';
    list.innerHTML = regions.length === 0
      ? `<p class="fineprint">${isTest ? '还没有候选框。请先载入图片 / PDF，再点“开始分析”。' : '还没有候选框。可自动分析版面或手动拖框。'}</p>`
      : regions.map((region, index) => {
          const active = region.id === fastState.selectedRegionId;
          const label = region.type === 'text' ? '题干文本' : region.type === 'option' ? '选项图' : '题图';
          const ready = Boolean(region.autoTrim?.data);
          if (isTest) {
            const x0 = Math.round(Number(region.x) || 0); const y0 = Math.round(Number(region.y) || 0);
            const w = Math.round(Number(region.w) || 0); const h = Math.round(Number(region.h) || 0);
            const ratio = Number(region.testRatio) > 0 ? ` · ${Number(region.testRatio).toFixed(2)}×正文宽` : '';
            return `<div class="fig-replace-region-row${active ? ' is-active' : ''}" data-fig-region-select="${escapeHtml(region.id)}" role="button" tabindex="0">`
              + `<span class="frr-no">#${index + 1}</span>`
              + `<span class="frr-meta">x ${x0}–${x0 + w - 1} · y ${y0}–${y0 + h - 1} · ${w}×${h}${ratio}</span>`
              + `<span class="frr-badge is-ready">figure</span>`
              + `<button type="button" class="frr-del" data-fig-region-delete="${escapeHtml(region.id)}" title="删除这个框">×</button>`
              + `</div>`;
          }
          return `<div class="fig-replace-region-row${active ? ' is-active' : ''}" data-fig-region-select="${escapeHtml(region.id)}" role="button" tabindex="0">`
            + `<span class="frr-no">${index + 1}</span>`
            + `<span class="frr-meta">第 ${region.page + 1} 页 · ${label} · ${Math.round(region.w)}×${Math.round(region.h)}</span>`
            + `<span class="frr-badge${ready ? ' is-ready' : ''}">${ready ? '已裁边' : '待裁边'}</span>`
            + `<button type="button" class="frr-del" data-fig-region-delete="${escapeHtml(region.id)}" title="删除这个框">×</button>`
            + `</div>`;
        }).join('');
  }

  /**
   * 换图模态：选中态的唯一写入口。
   * 只写一次 state，再一次性渲染两侧（图上框 + 下方候选框 + 按钮）；
   * 渲染函数只读 state、不回写 state，因此不会形成循环更新，调用方也无需再手动重渲染列表。
   * 状态未变化时直接返回（幂等），避免重复刷新与闪烁。
   */
  function figReplaceSetSelection(id) {
    if (!figReplaceState.open) return;
    if (fastState.selectedRegionId === id) return;
    fastState.selectedRegionId = id;
    fastSaveQueue();
    fastRenderBoxes();          // 图上框：按 state 刷新 is-active
    figReplaceSyncButtons();    // 内含候选框列表重渲染（只读 state）+ 按钮态
  }

  function figReplaceSelectRegion(id) {
    const q = fastActiveQuestion();
    if (!q) return;
    const region = (q.regions ?? []).find((entry) => entry.id === id);
    if (!region) return;
    // 跨页候选框的坐标基准是另一页：不翻页高亮，直接清空全部框，让用户在当前页重来。
    if (region.page !== fastState.page) {
      figReplaceClearRegions('已跨页：候选框只对当前页有效，已清空全部候选框');
      return;
    }
    figReplaceSetSelection(id);
  }

  /** 清空全部候选框（无确认弹窗）：框与页坐标绑定，翻页/跨页后旧框失效，直接清掉重来。 */
  function figReplaceClearRegions(message) {
    const q = fastActiveQuestion();
    if (q) q.regions = [];
    fastState.selectedRegionId = '';
    fastSaveQueue();
    fastRender();
    fastRenderBoxes();
    figReplaceSyncButtons();
    if (message) figReplaceHint(message);
  }

  function figReplaceDeleteRegion(id) {
    fastRemoveRegion(id);   // 复用：删除 + 清空选中 + 保存 + 全量重渲染（含列表）
    // 换图约定"默认选中第一框"：删掉当前框后若有剩余，补选第一个。
    const q = fastActiveQuestion();
    const regions = q ? (q.regions ?? []) : [];
    if (regions.length > 0 && !regions.some((region) => region.id === fastState.selectedRegionId)) {
      fastState.selectedRegionId = regions[0].id;
      fastSaveQueue();
    }
    fastRenderBoxes();
    figReplaceSyncButtons();
  }

  /** 当前用于替换的框：优先选中的题图框，否则第一个非文本框；换图场景任何框都算图。 */
  function figReplaceRegion() {
    const question = fastActiveQuestion();
    if (!question) return null;
    const all = question.regions ?? [];
    const figures = all.filter((region) => region.type !== 'text');
    const pool = figures.length > 0 ? figures : all; // 兜底：拖出的 text 框也当作要替换的图
    if (pool.length === 0) return null;
    const selected = pool.find((region) => region.id === fastState.selectedRegionId);
    return selected ?? pool[0];
  }

  /** 按"新图裁后宽 / 页宽 × 页宽cm"重算宽度，口径与 fastFigureBoxWidth 一致。 */
  function figReplaceWidthCm(region, dataUrl) {
    const page = fastState.pages[region?.page] ?? null;
    const pageWidthPx = page?.width || $('#fast-page-image')?.naturalWidth || 1;
    const pageWidthCm = Number(page?.widthCm) || FAST_TEXT_WIDTH_CM;
    let widthPx = Number(region?.autoTrim?.width) || 0;
    if (!widthPx && dataUrl) {
      // 兜底：裁边结果没带宽度时，从 data URL 读一次自然宽（异步函数在调用方已 decode）。
      widthPx = Number(region?.w) || 0;
    }
    if (!widthPx) return null;
    const cm = Math.round(Math.min(pageWidthCm, Math.max(FIG_REPLACE_CM_FLOOR, widthPx / pageWidthPx * pageWidthCm)) * 100) / 100;
    return cm;
  }

  function openFigureReplace(index) {
    const item = workbenchState.item;
    if (!item) { showToast('先选中一道题'); return; }
    const figs = figuresOfItem(item);
    const entry = figs[index];
    const fig = figureSourceMap(workbenchState.source.tex ?? $('#wb-tex')?.value ?? '')[index];
    if (!entry || !fig) { showToast(`图 ${index + 1} 定位失败，请刷新后重试`); return; }

    const modal = $('#fig-replace-modal');
    const body = $('#fig-replace-body');
    const shell = $('#smart-intake-crop-panel');
    if (!modal || !body || !shell) { showToast('换图界面未就绪'); return; }
    // 快速入库面板是懒初始化的（fastInit 只在首次进入智能入库时调）；
    // 从编辑页直接打开换图时它还没绑事件，这里确保初始化一次。
    if (typeof fastInit === 'function') fastInit();

    // 递增令牌：任何在途 async（分析/裁边/导入）一旦回来发现 token 变化即静默退出。
    figReplaceState.token += 1;
    Object.assign(figReplaceState, {
      open: true,
      mode: 'replace',
      lastTestResult: null,
      index,
      itemId: String(item.id),
      file: String(entry.file),
      scope: item.assetScope === 'drafts' ? 'drafts' : 'bank',
      assetRoot: String(item.assetRoot ?? ''),
      analyzed: false,
      denoise: 'off',              // 每次打开从「关」开始，不残留上次档位
      originalPages: new Map()     // 每次打开重置导入原样快照
    });

    // 借用整页框选面板：记下原位，搬进模态；关闭时原样搬回。
    figReplaceState.shellHome = shell.parentElement;
    figReplaceState.shellNext = shell.nextSibling;
    figReplaceBackupFast();
    body.appendChild(shell);
    shell.hidden = false;
    // 换图场景：新拖的框强制当题图（stem），拖完即触发自动裁边，确认按钮才会亮。
    // 不再改 #fast-region-type 的 DOM 值（右侧题目队列在本模态内是隐藏的）——
    // 由 figReplaceState.open 在 fastEndDraw 里决定新框类型。
    const denoiseSelect = $('#fig-replace-denoise');
    if (denoiseSelect) denoiseSelect.value = figReplaceState.denoise;
    const regionWrap = $('#fig-replace-regions');
    if (regionWrap) regionWrap.hidden = false;
    layoutTestSetChrome(false);
    figReplaceTargetLabel();
    figReplaceHint('上传图片 / PDF 或粘贴后框选');
    figReplaceSyncButtons();

    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
    else modal.setAttribute('open', '');
  }

  /** 工具箱「版面分析测试」入口：打开同一套换图弹窗的测试模式（不依赖题库题目、不写回）。 */
  function openLayoutTest() {
    const modal = $('#fig-replace-modal');
    const body = $('#fig-replace-body');
    const shell = $('#smart-intake-crop-panel');
    if (!modal || !body || !shell) { showToast('版面分析测试界面未就绪'); return; }
    if (typeof fastInit === 'function') fastInit();
    if (figReplaceState.open) closeFigureReplace();
    figReplaceState.token += 1;
    Object.assign(figReplaceState, {
      open: true,
      mode: 'test',
      lastTestResult: null,
      index: -1,
      itemId: '',
      file: '',
      scope: 'bank',
      assetRoot: '',
      analyzed: false,
      denoise: 'off',              // 测试模式降噪固定关，保证两引擎同条件
      originalPages: new Map()
    });
    figReplaceState.shellHome = shell.parentElement;
    figReplaceState.shellNext = shell.nextSibling;
    figReplaceBackupFast();
    body.appendChild(shell);
    shell.hidden = false;
    layoutTestSetChrome(true);
    const denoiseSelect = $('#fig-replace-denoise');
    if (denoiseSelect) denoiseSelect.value = 'off';
    const regionWrap = $('#fig-replace-regions');
    if (regionWrap) regionWrap.hidden = false;
    figReplaceHint('上传图片 / PDF 或粘贴后，选择引擎并点“开始分析”');
    figReplaceSyncButtons();

    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
    else modal.setAttribute('open', '');
  }

  function closeFigureReplace() {
    if (!figReplaceState.open) return;
    // ① 先关门并递增令牌：所有在途 async 回来即静默退出，不再写已归还的用户队列。
    figReplaceState.token += 1;
    figReplaceState.open = false;

    const modal = $('#fig-replace-modal');
    const shell = $('#smart-intake-crop-panel');
    if (modal && typeof modal.close === 'function' && modal.open) modal.close();
    if (modal) modal.hidden = true;

    // ② 清图片/框 DOM 引用：data URL 可能有几 MB，removeAttribute 让浏览器回收。
    const image = $('#fast-page-image');
    if (image) image.removeAttribute('src');
    const overlay = $('#fast-overlay');
    if (overlay) overlay.innerHTML = '';
    const empty = $('#fast-empty'); const stage = $('#fast-stage');
    if (empty) empty.hidden = false;
    if (stage) stage.hidden = true;
    $('#fast-pdf-file') && ($('#fast-pdf-file').value = '');
    $('#fast-image-file') && ($('#fast-image-file').value = '');

    // ③ 复位换图模态 UI：候选框列表、提示、按钮、降噪档位。
    const regionWrap = $('#fig-replace-regions');
    if (regionWrap) regionWrap.hidden = true;
    const regionList = $('#fig-replace-regions-list');
    if (regionList) regionList.innerHTML = '';
    const count = $('#fig-replace-regions-count');
    if (count) count.textContent = '0 个';
    const hint = $('#fig-replace-hint');
    if (hint) hint.textContent = '可直接拖框；或点“自动分析版面”生成候选框，框可点选、拖动、缩放';
    figReplaceHint('');
    const denoiseSelect = $('#fig-replace-denoise');
    if (denoiseSelect) denoiseSelect.value = 'off';
    const analyzeBtn = $('#fig-replace-analyze');
    if (analyzeBtn) analyzeBtn.disabled = true;
    const restoreBtn = $('#fig-replace-restore');
    if (restoreBtn) restoreBtn.disabled = true;
    const confirmBtn = $('#fig-replace-confirm');
    if (confirmBtn) confirmBtn.disabled = true;

    // ④ 面板归位后归还借用的 fastState（此时在途 async 已失效，不会污染用户队列）。
    if (shell && figReplaceState.shellHome) {
      figReplaceState.shellHome.insertBefore(shell, figReplaceState.shellNext);
      // 归还后面板显隐必须跟随当前入库 tab：若正在「智能入库」页，隐藏会导致关闭编辑框/换图后主区空白。
      shell.hidden = !(state.space === 'manage' && state.smartTab === 'crop');
    }
    figReplaceRestoreFast();

    // ⑤ 复位换图状态全字段，避免下次打开残留。
    Object.assign(figReplaceState, {
      mode: 'replace', lastTestResult: null,
      index: -1, itemId: '', file: '', scope: 'bank', assetRoot: '',
      analyzed: false, denoise: 'off', saved: null,
      shellHome: null, shellNext: null, originalPages: new Map()
    });
    layoutTestSetChrome(false);
  }

  /** 点「自动分析版面 / 开始分析」才跑：换图模式走 /layout/image，测试模式走 /layout/test（同页对比引擎）。 */
  async function figReplaceAnalyze() {
    if (!fastPageData() || fastState.busy) return;
    const token = figReplaceToken();
    const isTest = figReplaceState.mode === 'test';
    const button = $('#fig-replace-analyze');
    if (button) button.disabled = true;
    const denoise = isTest ? 'off' : figReplaceState.denoise;
    const engine = isTest ? figReplaceState.testEngine : '';
    figReplaceHint(isTest
      ? `正在分析版面（${layoutTestEngineLabel(engine)}）…`
      : `正在分析版面（${figReplaceDenoiseLabel(denoise)}）…`);
    try {
      // 测试模式：始终用导入原页做输入（不被上一轮摆正图污染），两引擎公平对比。
      const original = isTest ? figReplaceState.originalPages.get(fastState.page) : null;
      const inputData = original?.data || fastPageData();
      const endpoint = isTest ? `${API_PREFIX}/layout/test` : `${API_PREFIX}/layout/image`;
      const body = isTest
        ? { data: inputData, engine, denoise: 'off' }
        : { data: inputData, denoise };
      const result = await apiJson(endpoint, { method: 'POST', body });
      if (figReplaceStale(token)) return;
      if (result.ok !== true) throw new Error(result.message || result.error || '版面分析失败');
      const page = fastState.pages[fastState.page];
      if (result.data && page) {
        // 用摆正后的分析图替换当前页，坐标基准与结果 figures 一致。
        const image = await window.PhysicsCrop.loadImage(result.data);
        if (figReplaceStale(token)) return;
        page.data = result.data;
        page.width = image.naturalWidth || page.width;
        page.height = image.naturalHeight || page.height;
        page.deskewed = true;
      }
      const text = result.text ?? {};
      const figures = Array.isArray(result.figures) ? result.figures : [];
      const question = fastEnsureQuestion();
      // 只替换"非文本"框：保留用户已画的其他题图框会重复，故清空全部旧框重来。
      question.regions = [];
      for (const figure of figures) {
        const box = {
          x: Math.max(0, Math.round(Number(figure.x0) || 0)),
          y: Math.max(0, Math.round(Number(figure.y0) || 0)),
          w: Math.max(1, Math.round(Number(figure.w) || 0)),
          h: Math.max(1, Math.round(Number(figure.h) || 0))
        };
        if (box.w < 8 || box.h < 8) continue;
        const region = {
          id: `fr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          type: 'stem', page: fastState.page, ...box, autoTrim: null
        };
        if (isTest) region.testRatio = Number(figure.w_ratio_of_text) || 0;
        question.regions.push(region);
      }
      fastState.selectedRegionId = question.regions[0]?.id ?? '';
      figReplaceState.analyzed = true;
      if (isTest) {
        figReplaceState.lastTestResult = {
          engine: result.engine ?? engine,
          elapsedMs: Number(result.elapsedMs) || 0,
          size: result.size ?? null,
          textH: Number(result.textH) || 0,
          rotation: result.rotation ?? null,
          text,
          figures
        };
      }
      fastSaveQueue(); fastRender();
      if (isTest) {
        const rot = Math.abs(Number(result.rotation?.applied_deg ?? result.rotation?.detected_deg ?? 0));
        const th = Number(result.textH) || 0;
        const lineCount = Array.isArray(text.lines) ? text.lines.length : 0;
        figReplaceHint(question.regions.length > 0
          ? `分析完成（${layoutTestEngineLabel(result.engine)}）：正文宽 ${Math.round(Number(text.max_width) || 0)}px · 行高 ${Math.round(th)}px · 文本行 ${lineCount} · 图 ${question.regions.length} 处 · 倾斜 ${rot.toFixed(2)}° · ${Math.round(Number(result.elapsedMs) || 0)} ms`
          : `分析完成（${layoutTestEngineLabel(result.engine)}）：正文宽 ${Math.round(Number(text.max_width) || 0)}px · 未发现题图`,
          question.regions.length === 0);
      } else {
        figReplaceHint(figures.length > 0
          ? `版面分析完成（降噪${figReplaceDenoiseLabel(denoise)}）：正文宽 ${Math.round(Number(text.max_width) || 0)}px，识别到 ${question.regions.length} 个候选框（已选第 1 个）`
          : '版面分析未发现题图，请手动拖框', figures.length === 0);
        // 候选框逐个自动裁边，确认时直接取结果。
        for (const region of question.regions) {
          if (figReplaceStale(token)) return;
          try { await fastAutoTrimRegion(region); } catch { /* 单框失败保留原裁剪 */ }
        }
      }
      if (figReplaceStale(token)) return;
      fastSaveQueue(); fastRender(); figReplaceSyncButtons();
    } catch (error) {
      if (figReplaceStale(token)) return;
      figReplaceHint(`版面分析失败：${error?.message ?? error}`, true);
    } finally {
      if (!figReplaceStale(token)) figReplaceSyncButtons();
    }
  }

  /** 确认替换：裁边 → 写回 fig 文件 → 按新图重算 widthCm → 写 tex → 刷新预览。 */
  async function confirmFigureReplace() {
    const region = figReplaceRegion();
    if (!region) { figReplaceHint('先在图上框选题图', true); return; }
    const state = figReplaceState;
    if (!state.open || !state.itemId || !state.file) { figReplaceHint('目标图定位丢失，请重新打开', true); return; }
    const token = figReplaceToken();
    const button = $('#fig-replace-confirm');
    if (button) button.disabled = true;
    fastState.busy = true;
    figReplaceHint('正在裁边并替换…');
    try {
      let data = region.autoTrim?.data;
      if (!data) data = await fastAutoTrimRegion(region).then((r) => r?.data);
      if (figReplaceStale(token)) return; // 关闭后绝不写回题库
      if (!data || !String(data).startsWith('data:image/')) throw new Error('题图裁剪失败');
      const cm = figReplaceWidthCm(region, data);
      const written = await apiJson(`${API_PREFIX}/items/figure`, {
        method: 'POST',
        body: { id: state.scope === 'drafts' ? state.assetRoot : state.itemId, file: state.file, scope: state.scope, sessionId: SESSION_ID, data }
      });
      if (figReplaceStale(token)) return; // 写回已完成但模态已关闭：不再动编辑器
      if (written.ok !== true) throw new Error(written.message || written.error || '写回题图失败');
      // 换掉 asset 的缓存版本，确保预览/题卡立刻显示新图。
      bumpFigureVersion({ id: state.itemId, assetScope: state.scope, assetRoot: state.assetRoot }, state.file, state.scope);

      const tex = String(workbenchState.source.tex ?? $('#wb-tex')?.value ?? '');
      const nextTex = cm ? setFigureWidth(tex, state.index, cm) : tex;
      const message = `图 ${state.index + 1} 已替换${cm ? ` · 宽度 ${cm}cm` : ''}`;
      fastState.busy = false;
      closeFigureReplace();
      applyFigureTexEdit(nextTex, '');
      // 宽度可能没变（nextTex 相同 → applyFigureTexEdit 早退），但仍要用新版本号重渲染，
      // 否则 KaTeX 预览与右侧题卡继续显示被缓存的旧图。
      workbenchRenderKatex();
      renderWorkbenchSelected();
      showToast(message);
    } catch (error) {
      if (figReplaceStale(token)) return;
      figReplaceHint(`替换失败：${error?.message ?? error}`, true);
      showToast(`替换失败：${error?.message ?? error}`);
    } finally {
      if (!figReplaceStale(token)) {
        fastState.busy = false;
        figReplaceSyncButtons();
      }
    }
  }

  function cardAnswersVisible(id, ctx = null) {
    // ctx 为空时完全走全局：题库页题卡行为逐字不变。
    const overrides = ctx ? ctx.answerOverrides : state.answerOverrides;
    const fallback = ctx ? ctx.showAnswers : state.showAnswers;
    return overrides?.has(id) ? Boolean(overrides.get(id)) : fallback;
  }

  const questionBodyCache = new Map();

  /** 题卡正文单个块渲染（选项块套 .q-card-option，其余沿用原样式）。 */
  function cardBodyBlockHtml(block, item, interactive) {
    if (/^\s*[A-HＡ-Ｈ][．.、)）]/.test(block)) {
      return `<div class="q-card-option">${renderWithFigures(block, item, true, interactive)}</div>`;
    }
    return renderWithFigures(block, item, false, interactive);
  }

  function splitCardMarkdownBlocks(markdown) {
    return String(markdown ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/).filter((block) => block.trim() !== '');
  }

  /** 含 `（　）` / `＿＿＿＿` 占位符的题干块 → 匹配「同位置已填答案」版本的正则。 */
  function answerSwapPattern(plainBlock) {
    const text = String(plainBlock);
    if (!text.includes('（\u3000）') && !text.includes('＿＿＿＿')) return null;
    let pattern = '';
    for (let i = 0; i < text.length;) {
      if (text.startsWith('（\u3000）', i)) { pattern += '（[^\\n]*?）'; i += 3; continue; }
      if (text.startsWith('＿＿＿＿', i)) { pattern += '＿＿[^＿\\n]*?＿＿'; i += 4; continue; }
      pattern += text[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
    return new RegExp(`^${pattern}$`, 's');
  }

  function isAnswerSwapBlock(plainBlock, fullBlock) {
    try {
      const pattern = answerSwapPattern(String(plainBlock).trim());
      return pattern !== null && pattern.test(String(fullBlock).trim());
    } catch { return false; }
  }

  /**
   * 双态驻留正文：一次性输出「隐藏态 / 显示态」两套节点。
   * - 答案/解析新增块 → `.q-ans-zone.q-ans-on`（hidden 切换）
   * - 原位置替换（`\djykh` / `\djytk`）→ `.q-ans-swap` 内 `.q-ans-off` + `.q-ans-on`
   * 返回对齐后的 body 内部 HTML；若两块对不齐（极少见）返回 null，由调用方回退单态渲染。
   */
  function buildDualAnswerBodyHtml(item, plainMd, fullMd, visible) {
    const fullBlocks = splitCardMarkdownBlocks(fullMd);
    const plainBlocks = splitCardMarkdownBlocks(plainMd);
    let html = '';
    let j = 0;
    for (const fullBlock of fullBlocks) {
      const plainBlock = j < plainBlocks.length ? plainBlocks[j] : null;
      if (plainBlock !== null && fullBlock.trim() === plainBlock.trim()) {
        html += cardBodyBlockHtml(fullBlock, item, false);
        j += 1;
        continue;
      }
      if (plainBlock !== null && isAnswerSwapBlock(plainBlock, fullBlock)) {
        html += `<div class="q-ans-swap">`
          + `<div class="q-ans-off"${visible ? ' hidden' : ''}>${cardBodyBlockHtml(plainBlock, item, false)}</div>`
          + `<div class="q-ans-on"${visible ? '' : ' hidden'}>${cardBodyBlockHtml(fullBlock, item, false)}</div>`
          + `</div>`;
        j += 1;
        continue;
      }
      // 答案 / 解析新增块（含解析内部多段）：隐藏态整块不显示
      html += `<div class="q-ans-zone q-ans-on"${visible ? '' : ' hidden'}>${cardBodyBlockHtml(fullBlock, item, false)}</div>`;
    }
    if (j !== plainBlocks.length) return null;
    return html;
  }

  /** 题卡「显示 / 隐藏答案」：双态驻留卡只切 hidden，不重建 DOM、不重挂图片与公式。 */
  function applyCardAnswerVisibility(card, visible) {
    if (!card) return;
    card.querySelectorAll('.q-ans-on').forEach((node) => { node.hidden = !visible; });
    card.querySelectorAll('.q-ans-off').forEach((node) => { node.hidden = visible; });
  }

  /** 替换单张题卡节点：新节点首帧禁用过渡，避免 hover/active 过渡从默认态重新播放。 */
  function replaceCardNode(card, html) {
    if (!card || typeof html !== 'string' || html.trim() === '') return false;
    const holder = document.createElement('div');
    holder.innerHTML = html.trim();
    const next = holder.firstElementChild;
    if (!next) return false;
    next.classList.add('is-no-motion');
    card.replaceWith(next);
    requestAnimationFrame(() => requestAnimationFrame(() => next.classList.remove('is-no-motion')));
    return true;
  }

  /** 双态卡直接切换显隐；退化单态卡走重建闭包，保持旧行为。 */
  function toggleCardAnswerVisibility(card, visible, fallback) {
    const body = card?.querySelector('.q-card-body');
    if (body && body.dataset.ansMode === 'dual') {
      applyCardAnswerVisibility(card, visible);
      return;
    }
    if (typeof fallback === 'function') { fallback(); return; }
    applyCardAnswerVisibility(card, visible);
  }

  /** 题库页全局「显示答案/解析」：逐卡切 hidden，只有退化单态卡才触发整列兜底重建。 */
  function applyBankAnswerVisibility() {
    let needRebuild = false;
    document.querySelectorAll('#bank-list .q-card').forEach((card) => {
      const body = card.querySelector('.q-card-body');
      if (!body) return; // 摘要卡无答案区块
      if (body.dataset.ansMode === 'dual') applyCardAnswerVisibility(card, cardAnswersVisible(card.dataset.id));
      else needRebuild = true;
    });
    if (needRebuild) renderBank();
  }

  /** 精品卷详情页全局「显示答案/解析」：同样只切 hidden。 */
  function applyPaperDetailAnswerVisibility() {
    const detail = state.paperGallery.detail;
    if (!detail) return;
    const ctx = paperDetailCtx();
    let needRebuild = false;
    document.querySelectorAll('.pg-detail-list .q-card').forEach((card) => {
      const body = card.querySelector('.q-card-body');
      if (!body) return;
      if (body.dataset.ansMode === 'dual') applyCardAnswerVisibility(card, cardAnswersVisible(card.dataset.id, ctx));
      else needRebuild = true;
    });
    if (needRebuild) renderPaperDetail();
  }

  /**
   * 题卡正文渲染。新增可选 ctx（精品卷详情页用）：
   *   ctx = { texts, cart, answerOverrides, showAnswers }
   * 题库页调用不传 ctx → 全部走全局 state，DOM 与行为不变。
   * 非 interactive 时输出双态驻留（data-ans-mode="dual"），答案切换只切 hidden。
   */
  function renderQuestionBody(item, overrideTex = null, interactive = false, ctx = null) {
    const raw = typeof overrideTex === 'string' ? overrideTex : (ctx ? ctx.texts?.[item.id] : state.bank.texts[item.id]);
    const visible = cardAnswersVisible(item.id, ctx);
    // 题图清单也进缓存键：同一个 id 可能先按「没有图」渲染过（判卷页早期就是这样）。
    // interactive 也进键：编辑页预览带工具条/手柄，绝不能复用到题库页的普通 HTML。
    const figsKey = figuresOfItem(item).map((entry) => `${entry.file}:${entry.widthCm ?? ''}:${entry.align ?? ''}`).join(',');
    // 图片根也进缓存键：不同文件的预览图都叫 fig/qN.png，不区分 assetRoot 会互相命中缓存。
    const assetKey = `${item.assetScope ?? ''}:${item.assetRoot ?? ''}`;
    const bodyKey = `${item.id}|${assetKey}|${visible}|${figsKey}|${interactive ? 'i' : 'n'}|${raw ?? ''}`;
    const bodyCached = questionBodyCache.get(bodyKey);
    if (bodyCached !== undefined) return bodyCached;
    const rememberBody = (html) => { if (questionBodyCache.size > 300) questionBodyCache.clear(); questionBodyCache.set(bodyKey, html); return html; };
    const excerptBody = () => `<div class="q-card-excerpt">${escapeHtml(item.excerpt || '（片段为空）')}</div>`;
    if (typeof raw !== 'string') return rememberBody(excerptBody());
    const mdOf = (answers) => {
      try { return window.GuaMarkdown?.toMarkdown(raw, { answers }) ?? ''; } catch { return ''; }
    };
    // 按原顺序渲染：选项、答案、解析是 TeX 里的先后顺序，
    // 不能为了给选项套样式就把答案/解析提到选项前面。
    const singleBlocksHtml = (markdown) => markdown
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((block) => cardBodyBlockHtml(block, item, interactive))
      .join('');

    let bodyHtml = '';
    let markdownForFigs = '';
    if (interactive) {
      // 编辑页预览保持单态：带工具条/手柄的交互壳不能被双态副本重复
      const markdown = mdOf(visible);
      if (markdown.trim() === '') return rememberBody(excerptBody());
      bodyHtml = `<div class="q-card-body" data-ans-mode="single">${singleBlocksHtml(markdown)}</div>`;
      markdownForFigs = markdown;
    } else {
      const plainMd = mdOf(false);
      const fullMd = mdOf(true);
      const dualInner = plainMd.trim() === '' ? null : buildDualAnswerBodyHtml(item, plainMd, fullMd, visible);
      if (dualInner !== null) {
        bodyHtml = `<div class="q-card-body" data-ans-mode="dual">${dualInner}</div>`;
        markdownForFigs = visible ? fullMd : plainMd;
      } else {
        const markdown = visible ? fullMd : plainMd;
        if (markdown.trim() === '') return rememberBody(excerptBody());
        bodyHtml = `<div class="q-card-body" data-ans-mode="single">${singleBlocksHtml(markdown)}</div>`;
        markdownForFigs = markdown;
      }
    }

    const figs = figuresOfItem(item);
    if (figs.length > 0 && !/［图 \d+(?:\|[^］]*)?(?:\|[^］]*)?］/.test(markdownForFigs)) {
      bodyHtml += `<div class="q-card-figs">${figs.map((entry, order) => renderFigure(item, entry, order, false, 'flushleft', '', interactive)).join('')}</div>`;
    }
    return rememberBody(bodyHtml);
  }

  function renderChip(text, className = '', title = '') {
    const titleAttr = title === '' ? '' : ` title="${escapeHtml(title)}"`;
    return `<span class="q-chip${className === '' ? '' : ` ${className}`}"${titleAttr}>${escapeHtml(text)}</span>`;
  }

  const questionStats = new Map();
  /** 判分统计不在题库索引里：题卡先渲染，拿到 _stats/judging.json 后再补一次。 */
  async function ensureQuestionStats(ids) {
    if (!pb4IsAdmin()) return false; // CR-21：判分统计接口仅管理员可用
    const missing = ids.filter((id) => !questionStats.has(id));
    if (missing.length === 0) return false;
    try {
      const data = await apiJson(`${API_V2}/judge/question-stats?ids=${encodeURIComponent(missing.join(','))}`);
      const stats = data.stats || {};
      for (const id of missing) questionStats.set(id, stats[id] ?? null);
      return true;
    } catch { return false; }
  }

  /** 题型胶囊：题目ID 与题型保持原有展示样式，仅从胶囊流中独立出来。 */
  function renderQuestionTypeChip(item) {
    return item?.type ? renderChip(item.type, 'q-chip--type', '题型') : '';
  }

  /* ------------------------- 题卡元数据条（文本 + 分隔符） ------------------------- */

  /** 题干原文里的答案门控命令（与「显示答案/解析」同一来源）。 */
  const Q_ANSWER_CMD_RE = /\\(?:djykh|djytk|djyda)\{(?!\s*\})/;
  const Q_ANSWER_ENV_RE = /\\begin\{djyjiexi\}(?!\s*\\end\{djyjiexi\})/;

  /** 是否有答案：优先按原文答案命令判定（原文未载入时退回 meta.answer）。 */
  function questionHasAnswer(item, ctx = null) {
    const texts = ctx ? ctx.texts : state.bank.texts;
    const raw = texts?.[item?.id];
    if (typeof raw === 'string') return Q_ANSWER_CMD_RE.test(raw) || Q_ANSWER_ENV_RE.test(raw);
    return String(item?.answer ?? '').trim() !== '';
  }

  const Q_ANALYSIS_ENV_RE = /\\begin\{djyjiexi\}([\s\S]*?)\\end\{djyjiexi\}/;

  /** 是否有解析：优先看原文 djyjiexi 是否非空（原文未载入时退回 meta.analysis）。 */
  function questionHasAnalysis(item, ctx = null) {
    const texts = ctx ? ctx.texts : state.bank.texts;
    const raw = texts?.[item?.id];
    if (typeof raw === 'string') {
      const match = raw.match(Q_ANALYSIS_ENV_RE);
      return Boolean(match && match[1].trim() !== '');
    }
    return String(item?.analysis ?? '').trim() !== '';
  }

  const ANSWER_SOURCE_LABEL = { human: '人工', ai: 'AI', mixed: 'AI + 人工' };

  /**
   * 题卡元数据条：全部用「文本 + 分隔符」呈现（组内 `·`，组间细竖线），不再堆胶囊。
   * 顺序：答案信息 → 复核 → 归属（轨道·阶段）→ 章节 → 知识点 → 内容标注（难度/标签）→ 统计（得分率/难度系数）。
   * 空组整组省略；全空返回 ''，不占位。
   */
  function renderQuestionMeta(item, ctx = null) {
    if (!item) return '';
    const metaItem = (text, cls = '', title = '') => `<span class="q-meta-item${cls ? ` ${cls}` : ''}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text)}</span>`;
    const more = (text, title) => `<span class="q-meta-more" title="${escapeHtml(title)}">${escapeHtml(text)}</span>`;
    const sep = () => '<span class="q-meta-sep" aria-hidden="true">·</span>';
    const join = (parts) => parts.filter(Boolean).join(sep());
    const group = (key, html) => (html ? `<span class="q-meta-group q-meta-group--${key}">${html}</span>` : '');
    const groups = [];

    // 1) 答案信息：是否有答案（+ 答案来源）
    const answerParts = [];
    if (item.id) {
      if (questionHasAnswer(item, ctx)) {
        answerParts.push(metaItem('有答案', 'q-meta-answer is-yes', '题干原文含答案/解析内容'));
        const sourceLabel = ANSWER_SOURCE_LABEL[item.answerSource] ?? '';
        if (sourceLabel) answerParts.push(metaItem(sourceLabel, 'q-meta-answer-source', `答案来源：${sourceLabel}`));
      } else {
        answerParts.push(metaItem('无答案', 'q-meta-answer is-no', '题干原文没有答案/解析内容'));
      }
    }
    groups.push(group('answer', join(answerParts)));

    // 2) 是否已复核：已复核 / 待订正 / 未复核
    const review = String(item.review || '').trim();
    const reviewLabel = review === '已复核' ? '已复核' : review === '待订正' ? '待订正' : '未复核';
    const reviewCls = review === '已复核' ? 'is-ok' : review === '待订正' ? 'is-warn' : 'is-none';
    const reviewTitle = review === '' ? '尚未标注复核状态' : (item.reviewNote ? `${reviewLabel}：${item.reviewNote}` : `复核状态：${reviewLabel}`);
    groups.push(group('review', metaItem(reviewLabel, `q-meta-review ${reviewCls}`, reviewTitle)));

    // 3) 归属：轨道 · 阶段
    const trackStage = [item.track, item.stage].map((value) => String(value || '').trim()).filter(Boolean);
    groups.push(group('track', join(trackStage.map((value) => metaItem(value, '', value === item.track ? '轨道' : '阶段')))));

    // 4) 章节：最多 1 个 + 其余计数
    const catalog = Array.isArray(item.catalog) ? item.catalog.filter((entry) => entry && entry.name) : [];
    if (catalog.length > 0) {
      const first = catalog[0];
      const firstPath = Array.isArray(first.path) && first.path.length > 0 ? first.path.join(' / ') : first.name;
      const catParts = [metaItem(first.name, 'q-meta-catalog', firstPath)];
      if (catalog.length > 1) catParts.push(more(`+${catalog.length - 1}`, catalog.slice(1).map((entry) => ((entry.path || []).join(' / ') || entry.name)).join('\n')));
      groups.push(group('catalog', join(catParts)));
    }

    // 5) 知识点：最多 2 个 + 其余计数（悬停给出全名与路径）
    const knowledge = Array.isArray(item.knowledge) ? item.knowledge.filter((entry) => entry && entry.name) : [];
    if (knowledge.length > 0) {
      const knowParts = knowledge.slice(0, 2).map((entry) => {
        const full = Array.isArray(entry.path) && entry.path.length > 0 ? entry.path.join(' / ') : entry.name;
        return metaItem(entry.name, 'q-meta-know', full);
      });
      if (knowledge.length > 2) knowParts.push(more(`+${knowledge.length - 2} 知识点`, knowledge.slice(2).map((entry) => {
        const full = Array.isArray(entry.path) && entry.path.length > 0 ? entry.path.join(' / ') : '';
        return full ? `${entry.name}（${full}）` : entry.name;
      }).join('\n')));
      groups.push(group('know', join(knowParts)));
    }

    // 6) 内容标注：难度 · 标签
    const markParts = [];
    if (item.difficulty !== null && item.difficulty !== undefined && item.difficulty !== '') markParts.push(metaItem(`难度 ${item.difficulty}`, 'q-meta-diff', '人工标注难度'));
    const tags = Array.isArray(item.tags) ? item.tags.map((tag) => String(tag || '').trim()).filter(Boolean) : [];
    if (tags.length > 0) {
      tags.slice(0, 3).forEach((tag) => markParts.push(metaItem(`#${tag}`, 'q-meta-tag', tag)));
      if (tags.length > 3) markParts.push(more(`+${tags.length - 3}`, tags.slice(3).join('、')));
    }
    if (markParts.length > 0) groups.push(group('mark', join(markParts)));

    // 7) 统计：得分率（+ 难度系数，仅在未人工标难度时）
    const stats = item.judging ?? questionStats.get(item.id);
    const statParts = [];
    if (stats && typeof stats.rate === 'number') {
      const rate = Math.round(stats.rate * 1000) / 10;
      statParts.push(metaItem(`得分率 ${rate}%`, 'q-meta-rate', `${stats.attempts ?? 0} 份答卷 · 正确 ${stats.correct ?? 0}/${stats.subs_total ?? 0} 小问`));
      if (item.difficulty === null || item.difficulty === undefined || item.difficulty === '') {
        statParts.push(metaItem(`难度系数 ${stats.rate.toFixed(2)}`, 'q-meta-rate', '实测难度系数 = 等权得分率（越大越容易）'));
      }
    }
    if (statParts.length > 0) groups.push(group('stats', join(statParts)));

    const visible = groups.filter(Boolean);
    if (visible.length === 0) return '';
    return `<div class="q-meta-strip">${visible.join('')}</div>`;
  }

  /* ---------------- 知识点 / 章节树（工作台编辑框复用，含搜索过滤） ---------------- */

  function metaKnowledgeRoot(point) {
    const library = point.library || (/^C\d/.test(String(point.id)) ? 'competition' : 'points');
    if (library === 'competition' || point.root === '竞赛') return '竞赛';
    if (String(point.root || '').includes('二轮') || point.board === '二轮') return '二轮';
    return '一轮';
  }

  async function loadMetaTreeData() {
    if (metaTreeState.data) return;
    const [knowledge, catalog] = await Promise.all([apiJson(`${API_PREFIX}/knowledge-points`), apiJson(`${API_PREFIX}/catalog`)]);
    metaTreeState.data = { knowledge, catalog };
  }

  const metaTreeSearchText = new WeakMap();
  const metaTreeSearchTimers = new WeakMap();
  const metaTreeSearchComposing = new WeakSet();

  function metaTreeLeafSearchText(leaf) {
    let text = metaTreeSearchText.get(leaf);
    if (text === undefined) {
      text = String(leaf.textContent || '').toLowerCase();
      metaTreeSearchText.set(leaf, text);
    }
    return text;
  }

  function filterMetaTree(input, tree) {
    if (!tree) return;
    const term = String(input?.value || '').trim().toLowerCase();
    const matchedGroups = new Set();
    for (const leaf of tree.querySelectorAll('.meta-tree-leaf')) {
      const match = term === '' || metaTreeLeafSearchText(leaf).includes(term);
      const hide = !match;
      if (leaf.hidden !== hide) leaf.hidden = hide;
      if (match && term !== '') {
        let group = leaf.parentElement?.closest('details');
        while (group && tree.contains(group)) {
          matchedGroups.add(group);
          group = group.parentElement?.closest('details') || null;
        }
      }
    }
    for (const group of tree.querySelectorAll('details')) {
      const open = term !== '' && matchedGroups.has(group);
      if (group.open !== open) group.open = open;
    }
  }

  // 输入法组合期间不重排树（避免拼音逐字母改写大量 DOM），提交后立即过滤；普通输入防抖 60ms
  function scheduleMetaTreeFilter(input, tree, immediate = false) {
    if (!input || !tree) return;
    if (metaTreeSearchComposing.has(input)) return;
    const pending = metaTreeSearchTimers.get(input);
    if (pending) window.clearTimeout(pending);
    const run = () => {
      metaTreeSearchTimers.delete(input);
      if (metaTreeSearchComposing.has(input)) return;
      filterMetaTree(input, tree);
    };
    if (immediate) { run(); return; }
    metaTreeSearchTimers.set(input, window.setTimeout(run, 60));
  }

  function bindMetaTreeSearchInput(input, getTree) {
    if (!input) return;
    input.addEventListener('compositionstart', () => { metaTreeSearchComposing.add(input); });
    input.addEventListener('compositionend', () => {
      metaTreeSearchComposing.delete(input);
      scheduleMetaTreeFilter(input, getTree(), true);
    });
    input.addEventListener('input', (event) => {
      if (event.isComposing || metaTreeSearchComposing.has(input)) return;
      scheduleMetaTreeFilter(input, getTree(), String(input.value ?? '') === '');
    });
  }

  function renderAiAnswerBadge(item) {
    if (!item || (item.answerSource !== 'ai' && item.answerSource !== 'mixed')) return '';
    const text = item.answerSource === 'mixed' ? 'AI + 人工答案' : 'AI 生成答案';
    return `<span class="q-ai-badge" title="该题答案/解析由模型生成，请复核">${text}</span>`;
  }

  function shortOf(item) {
    const text = String(item?.excerpt ?? '').replace(/\s+/g, ' ').trim();
    if (text === '') return String(item?.id ?? '未命名题目');
    return text.length > 42 ? `${text.slice(0, 42)}…` : text;
  }

  function updateMetaBatchBar() {
    const bar = $('#meta-batch-bar');
    if (!bar) return;
    bar.hidden = !metaBatch.active;
    const start = $('#meta-batch-start');
    if (start) {
      start.classList.toggle('is-active', metaBatch.active);
      start.innerHTML = `${ICON(metaBatch.active ? 'x' : 'layers')}${metaBatch.active ? '退出批量' : '批量编辑'}`;
    }
    if (!metaBatch.active) return;
    const count = metaBatch.selected.size;
    setText('meta-batch-count', `已选 ${count} 题`);
    const open = $('#meta-batch-open'); if (open) open.disabled = count === 0 || metaBatch.busy;
    const clear = $('#meta-batch-clear'); if (clear) clear.disabled = count === 0 || metaBatch.busy;
  }

  function setMetaBatchActive(active) {
    metaBatch.active = active;
    if (!active) metaBatch.selected.clear();
    if (active) showToast('已进入元数据选择模式：勾选题目后可批量编辑');
    renderBank();
  }

  function toggleMetaBatch(id, force = undefined) {
    if (!id) return;
    const add = typeof force === 'boolean' ? force : !metaBatch.selected.has(id);
    if (add) metaBatch.selected.add(id);
    else metaBatch.selected.delete(id);
    renderBank();
  }

  function metaBatchStages(track) {
    if (track !== '' && INTAKE_STAGES[track]) return INTAKE_STAGES[track];
    return [...new Set(Object.values(INTAKE_STAGES).flat())];
  }

  function fillMetaBatchSelects() {
    const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
    const constant = (value, label) => `<option value="${escapeHtml(value)}" selected>${escapeHtml(label)}</option>`;
    const track = $('#meta-batch-track');
    if (track) track.innerHTML = constant('__keep__', '不修改') + option('', '清空') + ['高考','竞赛','强基','自编'].map((value) => option(value, value)).join('');
    const stage = $('#meta-batch-stage');
    if (stage) stage.innerHTML = constant('__keep__', '不修改') + option('', '清空') + metaBatchStages('').map((value) => option(value, value)).join('');
    const kind = $('#meta-batch-kind');
    if (kind) kind.innerHTML = constant('__keep__', '不修改') + option('', '清空') + ['理论','实验'].map((value) => option(value, value)).join('');
    const review = $('#meta-batch-review');
    if (review) review.innerHTML = constant('__keep__', '不修改') + option('', '清空') + ['未复核','已复核','待订正'].map((value) => option(value, value)).join('');
    const type = $('#meta-batch-type');
    if (type) type.innerHTML = constant('__keep__', '不修改') + option('', '清空') + ['选择题','实验题','计算题','填空题'].map((value) => option(value, value)).join('');
    const difficulty = $('#meta-batch-difficulty');
    if (difficulty) difficulty.innerHTML = constant('__keep__', '不修改') + option('', '清空') + ['1','2','3','4','5'].map((value) => option(value, `${value} 级`)).join('');
    const answerSource = $('#meta-batch-answer-source');
    if (answerSource) answerSource.innerHTML = constant('__keep__', '不修改') + option('', '清空') + option('human', '人工') + option('ai', 'AI 求解') + option('mixed', 'AI + 人工');
  }

  function metaBatchPatch() {
    const value = (id) => $(id)?.value ?? '__keep__';
    const patch = {};
    const take = (key, id) => { const next = value(id); if (next !== '__keep__') patch[key] = next; };
    take('track', '#meta-batch-track');
    take('stage', '#meta-batch-stage');
    take('kind', '#meta-batch-kind');
    take('review', '#meta-batch-review');
    take('type', '#meta-batch-type');
    take('difficulty', '#meta-batch-difficulty');
    take('answerSource', '#meta-batch-answer-source');
    if (Object.prototype.hasOwnProperty.call(patch, 'difficulty')) patch.difficulty = patch.difficulty === '' ? null : Number(patch.difficulty);
    const source = $('#meta-batch-source')?.value.trim() ?? '';
    if (source !== '') patch.source = source;
    const note = $('#meta-batch-review-note')?.value.trim() ?? '';
    if (note !== '') patch.reviewNote = note;
    const tags = $('#meta-batch-tags')?.value.trim() ?? '';
    if (tags !== '') patch.tags = tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean);
    if (Array.isArray(metaBatch.catalog)) patch.catalog = metaBatch.catalog;
    return patch;
  }

  function updateMetaBatchPreview() {
    const patch = metaBatchPatch();
    const labels = { track: '轨道', stage: '阶段', kind: '种类', review: '复核', type: '题型', difficulty: '难度', source: '来源', reviewNote: '复核备注', tags: '标签', catalog: '章节目录', answerSource: '答案来源' };
    const node = $('#meta-batch-preview');
    const apply = $('#meta-batch-apply');
    if (!node) return;
    const entries = Object.keys(patch);
    if (entries.length === 0) { node.textContent = '未选择任何字段'; if (apply) apply.disabled = true; return; }
    node.innerHTML = `<span>将写入：</span>${entries.map((key) => `<b>${escapeHtml(labels[key] || key)}</b>`).join('')}<span>·</span><strong>${formatNumber(metaBatch.selected.size)} 题</strong>`;
    if (apply) apply.disabled = metaBatch.selected.size === 0 || metaBatch.busy;
  }

  /* ---------------------------- 元数据 Excel ---------------------------- */

  const metaSheetState = { rows: [], errors: [], total: 0, changed: 0, busy: false };

  function metaSheetModal() { return $('#meta-sheet-modal'); }

  function setMetaSheetStatus(text, cls = '') {
    const node = $('#meta-sheet-status');
    if (!node) return;
    node.className = `meta-sheet-status${cls === '' ? '' : ` ${cls}`}`;
    node.innerHTML = text;
  }

  function openMetaSheet() {
    const modal = metaSheetModal();
    if (!modal) return;
    metaSheetState.rows = []; metaSheetState.errors = []; metaSheetState.total = 0; metaSheetState.changed = 0;
    const selected = $('#meta-sheet-export-selected');
    if (selected) selected.disabled = !(metaBatch.active && metaBatch.selected.size > 0);
    setMetaSheetStatus('导出 → 在 Excel 里改 → 导入。留空表示不修改，填 <code>-</code> 表示清空。');
    const preview = $('#meta-sheet-preview'); if (preview) preview.innerHTML = '';
    const apply = $('#meta-sheet-apply'); if (apply) apply.disabled = true;
    if (modal.parentElement !== document.body) document.body.append(modal);
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal(); else modal.setAttribute('open', '');
  }

  function closeMetaSheet() {
    const modal = metaSheetModal();
    if (modal) { if (typeof modal.close === 'function' && modal.open) modal.close(); modal.hidden = true; }
  }

  function metaSheetValue(value) {
    if (value === null || value === undefined) return '（空）';
    if (Array.isArray(value)) return value.map((entry) => (entry && typeof entry === 'object' ? entry.name || entry.id || '' : String(entry))).filter(Boolean).join('、') || '（空）';
    if (typeof value === 'object') return value.name || value.id || JSON.stringify(value);
    return String(value);
  }

  function renderMetaSheet() {
    const status = `共 <b>${metaSheetState.total}</b> 行 · 有变化 <b>${metaSheetState.changed}</b> 行 · 错误 <b>${metaSheetState.errors.length}</b> 处`;
    if (metaSheetState.errors.length > 0) {
      setMetaSheetStatus(`${status}<ul class="meta-sheet-errors">${metaSheetState.errors.slice(0, 30).map((error) => `<li>第 ${escapeHtml(error.row ?? '')} 行 ${escapeHtml(error.id || '')} · ${escapeHtml(error.field || '')}：${escapeHtml(error.message || '')}</li>`).join('')}${metaSheetState.errors.length > 30 ? '<li>… 还有更多，先在 Excel 里修正</li>' : ''}</ul>`, 'is-error');
    } else if (metaSheetState.changed === 0) {
      setMetaSheetStatus(`${status} · 没有需要写入的改动`, 'is-done');
    } else {
      setMetaSheetStatus(`${status} · 点「应用更改」写入题库`, 'is-done');
    }
    const preview = $('#meta-sheet-preview');
    if (preview) {
      if (metaSheetState.rows.length === 0) { preview.innerHTML = ''; }
      else {
        const rows = [];
        for (const change of metaSheetState.rows.slice(0, 200)) {
          for (const [field, diff] of Object.entries(change.diff || {})) {
            rows.push(`<tr><td>${escapeHtml(change.id)}</td><td>${escapeHtml(field)}</td><td class="val">${escapeHtml(metaSheetValue(diff.from))}</td><td class="val">${escapeHtml(metaSheetValue(diff.to))}</td></tr>`);
          }
        }
        preview.innerHTML = `<table class="meta-sheet-table"><thead><tr><th>题号</th><th>字段</th><th>原值</th><th>新值</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
      }
    }
    const apply = $('#meta-sheet-apply');
    if (apply) apply.disabled = metaSheetState.busy || metaSheetState.errors.length > 0 || metaSheetState.changed === 0;
  }

  async function metaSheetExport(mode) {
    if (metaSheetState.busy) return;
    let url = `${API_V2}/meta-sheet/export?mode=${encodeURIComponent(mode)}`;
    if (mode === 'filtered') url += `&${bankQuery()}`;
    if (mode === 'ids') {
      const ids = [...metaBatch.selected];
      if (ids.length === 0) { window.alert('先勾选题目'); return; }
      url += `&ids=${encodeURIComponent(ids.join(','))}`;
    }
    metaSheetState.busy = true;
    setMetaSheetStatus('正在生成 Excel…');
    try {
      const now = new Date();
      const pad = (value) => String(value).padStart(2, '0');
      const name = `题库元数据-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.xlsx`;
      await downloadUrl(url, name);
      setMetaSheetStatus('Excel 已导出。改完后点「导入 Excel」，先看差异再应用。', 'is-done');
    } catch (error) {
      setMetaSheetStatus(`导出失败：${escapeHtml(error?.message ?? error)}`, 'is-error');
    } finally {
      metaSheetState.busy = false;
    }
  }

  async function metaSheetImport(file) {
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) { window.alert('只支持 .xlsx'); return; }
    metaSheetState.busy = true;
    setMetaSheetStatus(`正在解析 ${escapeHtml(file.name)}…`);
    try {
      const response = await fetch(`${API_V2}/meta-sheet/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        body: await file.arrayBuffer()
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error || `解析失败 HTTP ${response.status}`);
      metaSheetState.rows = data.rows || [];
      metaSheetState.errors = data.errors || [];
      metaSheetState.total = Number(data.total) || 0;
      metaSheetState.changed = Number(data.changed) || 0;
      renderMetaSheet();
    } catch (error) {
      setMetaSheetStatus(`导入失败：${escapeHtml(error?.message ?? error)}`, 'is-error');
      metaSheetState.rows = []; metaSheetState.errors = []; metaSheetState.changed = 0;
    } finally {
      metaSheetState.busy = false;
      renderMetaSheet();
    }
  }

  async function metaSheetApply() {
    if (metaSheetState.busy || metaSheetState.rows.length === 0 || metaSheetState.errors.length > 0) return;
    if (!window.confirm(`应用 ${metaSheetState.changed} 行元数据修改？只写 meta.yml，会先自动备份。`)) return;
    metaSheetState.busy = true;
    const button = $('#meta-sheet-apply');
    if (button) { button.disabled = true; button.textContent = '应用中…'; }
    const rows = metaSheetState.rows;
    let done = 0;
    const failed = [];
    try {
      for (let index = 0; index < rows.length; index += 30) {
        const chunk = rows.slice(index, index + 30);
        const result = await apiJson(`${API_V2}/meta-sheet/apply`, { method: 'POST', body: { rows: chunk } });
        if (result.ok !== true) failed.push(...(result.failed || []).map((entry) => entry.id ?? entry));
        done += chunk.length;
        setMetaSheetStatus(`应用中… ${Math.min(done, rows.length)}/${rows.length}${failed.length ? ` · 失败 ${failed.length}` : ''}`);
      }
      showToast(failed.length === 0 ? `已写入 ${rows.length} 题元数据` : `写入完成，失败 ${failed.length} 题`);
      closeMetaSheet();
      await loadBank();
    } catch (error) {
      setMetaSheetStatus(`应用失败：${escapeHtml(error?.message ?? error)}`, 'is-error');
    } finally {
      metaSheetState.busy = false;
      if (button) { button.disabled = false; button.textContent = '应用更改'; }
      renderMetaSheet();
    }
  }

  function bindMetaSheet() {
    $('#meta-sheet-open')?.addEventListener('click', openMetaSheet);
    $('#meta-sheet-close')?.addEventListener('click', closeMetaSheet);
    $('#meta-sheet-cancel')?.addEventListener('click', closeMetaSheet);
    $('#meta-sheet-export-all')?.addEventListener('click', () => void metaSheetExport('all'));
    $('#meta-sheet-export-filtered')?.addEventListener('click', () => void metaSheetExport('filtered'));
    $('#meta-sheet-export-selected')?.addEventListener('click', () => void metaSheetExport('ids'));
    $('#meta-sheet-import')?.addEventListener('click', () => $('#meta-sheet-file')?.click());
    $('#meta-sheet-file')?.addEventListener('change', (event) => { const file = event.target.files?.[0]; event.target.value = ''; void metaSheetImport(file); });
    $('#meta-sheet-apply')?.addEventListener('click', () => void metaSheetApply());
  }

  function openMetaBatchModal() {
    if (metaBatch.selected.size === 0) { showToast('先勾选要编辑的题目'); return; }
    const modal = $('#meta-batch-modal');
    if (!modal) return;
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
    fillMetaBatchSelects();
    for (const id of ['meta-batch-source','meta-batch-review-note','meta-batch-tags','meta-batch-catalog-input']) { const input = $(`#${id}`); if (input) input.value = ''; }
    metaBatch.catalog = null;
    const batchCatalog = $('#meta-batch-catalog-chips'); if (batchCatalog) batchCatalog.innerHTML = '';
    const summary = $('#meta-batch-summary'); if (summary) summary.textContent = `已选 ${metaBatch.selected.size} 题；只写 meta.yml，不动题目片段与配图。`;
    const message = $('#meta-batch-message'); if (message) message.textContent = '';
    updateMetaBatchPreview();
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal(); else modal.setAttribute('open', '');
    modal.style.zIndex = '2147483647';
  }

  function closeMetaBatchModal() {
    const modal = $('#meta-batch-modal');
    if (modal) { if (typeof modal.close === 'function' && modal.open) modal.close(); modal.hidden = true; }
  }

  async function applyMetaBatch() {
    if (metaBatch.busy) return;
    const patch = metaBatchPatch();
    if (metaBatch.selected.size === 0) { showToast('没有选中题目'); return; }
    if (Object.keys(patch).length === 0) { showToast('请选择至少一个要修改的字段'); return; }
    const ids = [...metaBatch.selected];
    const button = $('#meta-batch-apply');
    const message = $('#meta-batch-message');
    metaBatch.busy = true;
    if (button) { button.disabled = true; button.textContent = '保存中…'; }
    if (message) message.textContent = '';
    const updated = [];
    const failed = [];
    try {
      for (let index = 0; index < ids.length; index += 100) {
        const chunk = ids.slice(index, index + 100);
        const result = await apiJson(`${API_PREFIX}/items/update`, { method: 'POST', body: { ids: chunk, patch } });
        if (result.ok !== true) throw new Error(result.message || '批量保存失败');
        if (Array.isArray(result.updated)) updated.push(...result.updated);
        if (Array.isArray(result.failed)) failed.push(...result.failed);
      }
      closeMetaBatchModal();
      setMetaBatchActive(false);
      await loadBank();
      window.dispatchEvent(new CustomEvent('pb3:item-saved', { detail: { ids: updated } }));
      showToast(`批量元数据已保存 · ${updated.length} 题${failed.length > 0 ? ` · ${failed.length} 题失败` : ''}`);
    } catch (error) {
      if (message) message.textContent = String(error?.message ?? error);
      showToast(`批量保存失败：${error?.message ?? error}`);
    } finally {
      metaBatch.busy = false;
      if (button) { button.disabled = false; button.textContent = '应用到已选题目'; }
      updateMetaBatchBar();
      updateMetaBatchPreview();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 题目精修                                                           */
  /* ------------------------------------------------------------------ */

  function workbenchQuery() {
    const filters = workbenchState.filters;
    const params = new URLSearchParams();
    if (filters.search.trim() !== '') params.set('q', filters.search.trim());
    if (filters.type !== 'all') params.set('types', filters.type);
    if (filters.track !== '') params.set('tracks', filters.track);
    if (filters.stage !== '') params.set('stages', filters.stage);
    if (filters.kind !== '') params.set('kinds', filters.kind);
    if (filters.review !== '') params.set('reviews', filters.review);
    if (filters.answerSource !== '') params.set('answerSources', filters.answerSource);
    params.set('page', String(workbenchState.page));
    params.set('pageSize', '20');
    return params.toString();
  }

  function workbenchFilterOptions(id, values, current, allLabel) {
    const select = $(id);
    if (!select) return;
    const options = [`<option value="">${escapeHtml(allLabel)}</option>`];
    for (const entry of values ?? []) {
      options.push(`<option value="${escapeHtml(entry.value)}"${entry.value === current ? ' selected' : ''}>${escapeHtml(entry.value)}</option>`);
    }
    select.innerHTML = options.join('');
  }

  function renderWorkbenchFacets() {
    const facets = workbenchState.facets ?? {};
    workbenchFilterOptions('#workbench-track', facets.track, workbenchState.filters.track, '全部');
    workbenchFilterOptions('#workbench-stage', facets.stage, workbenchState.filters.stage, '全部');
    workbenchFilterOptions('#workbench-kind', facets.kind, workbenchState.filters.kind, '全部');
    workbenchFilterOptions('#workbench-review', facets.review, workbenchState.filters.review, '全部');
    const answerSource = $('#workbench-answer-source');
    if (answerSource) answerSource.value = workbenchState.filters.answerSource;
    const type = $('#workbench-type');
    if (type) {
      const values = Array.isArray(facets.type) ? facets.type : [];
      type.innerHTML = `<option value="all">全部</option>${values.map((entry) => `<option value="${escapeHtml(entry.value)}"${entry.value === workbenchState.filters.type ? ' selected' : ''}>${escapeHtml(entry.value)}</option>`).join('')}`;
    }
  }

  function workbenchItemHtml(item) {
    const active = workbenchState.selectedId === item.id;
    const summary = String(item.excerpt || item.source || '').slice(0, 72);
    const removable = workbenchState.adapter !== 'staging';
    const checked = removable && workbenchBatch.has(item.id);
    const checkHtml = removable
      ? `<label class="workbench-item-check" title="选择题目" onclick="event.stopPropagation()"><input type="checkbox" data-wb-select="${escapeHtml(item.id)}"${checked ? ' checked' : ''}><span class="box"></span></label>`
      : '';
    const deleteHtml = removable
      ? `<button class="workbench-item-delete" type="button" data-wb-delete="${escapeHtml(item.id)}" title="删除题目" aria-label="删除题目">${ICON('trash')}</button>`
      : '';
    const dupHtml = !removable && item.overwriteTarget ? '<span class="workbench-item-dup" title="扫描判重发现与题库已有题重复">已重复</span>' : '';
    return `<article class="workbench-item${active ? ' is-active' : ''}${checked ? ' is-batch-selected' : ''}" data-wb-id="${escapeHtml(item.id)}" tabindex="0" role="button" aria-label="精修 ${escapeHtml(item.id)}">
      ${checkHtml}
      <div class="workbench-item-main">
        <div class="workbench-item-head">
          <span class="workbench-item-type">${escapeHtml(item.type || '题目')}</span>
          <span class="workbench-item-id" title="${escapeHtml(item.id)}">${escapeHtml(item.id)}</span>
          ${dupHtml}
          <span class="workbench-item-time">${escapeHtml(item.updated ? relativeTime(item.updated) : '')}</span>
        </div>
        <div class="workbench-item-title" title="${escapeHtml(summary)}">${escapeHtml(summary || '暂无题干摘要')}</div>
      </div>
      ${deleteHtml}
    </article>`;
  }

  function renderWorkbenchList() {
    const list = $('#workbench-list');
    if (!list) return;
    if (workbenchState.loading) { list.innerHTML = '<div class="bank-loading"><span></span><span></span><span></span><strong>正在读取题库…</strong></div>'; syncWorkbenchBatchUI(); return; }
    if (workbenchState.error) { list.innerHTML = `<div class="bank-empty">${ICON('database')}<strong>题库读取失败</strong><p>${escapeHtml(workbenchState.error)}</p><button class="btn btn--ghost btn--sm" type="button" data-workbench-retry>重试</button></div>`; syncWorkbenchBatchUI(); return; }
    if (workbenchState.items.length === 0) { list.innerHTML = `<div class="bank-empty">${ICON('search')}<strong>没有匹配的题目</strong><p>调整筛选条件后再试。</p></div>`; syncWorkbenchBatchUI(); return; }
    list.innerHTML = workbenchState.items.map(workbenchItemHtml).join('');
    setText('workbench-count', `共 ${formatNumber(workbenchState.total)} 题`);
    const info = $('#workbench-pager-info');
    if (info) info.textContent = `第 ${workbenchState.page} / ${workbenchState.pages} 页`;
    const pager = $('#workbench-pager-btns');
    if (pager) {
      pager.innerHTML = `<button type="button" data-wb-page="${workbenchState.page - 1}"${workbenchState.page <= 1 ? ' disabled' : ''}>‹</button><span>${workbenchState.page}</span><button type="button" data-wb-page="${workbenchState.page + 1}"${workbenchState.page >= workbenchState.pages ? ' disabled' : ''}>›</button>`;
    }
    syncWorkbenchBatchUI();
  }

  function syncWorkbenchBatchUI() {
    const ids = workbenchState.items.map((item) => item.id);
    const selected = ids.filter((id) => workbenchBatch.has(id)).length;
    const all = ids.length > 0 && selected === ids.length;
    const removable = workbenchState.adapter !== 'staging';
    const button = $('#workbench-batch-delete');
    if (button) { button.disabled = workbenchBatch.size === 0; button.textContent = workbenchBatch.size > 0 ? `批量删除（${workbenchBatch.size}）` : '批量删除'; }
    const count = $('#workbench-batch-count');
    if (count) { count.hidden = workbenchBatch.size === 0; count.textContent = `已选 ${workbenchBatch.size} 题`; }
    const modalBatch = $('#edit-modal-batch-delete');
    if (modalBatch) {
      modalBatch.hidden = !removable;
      modalBatch.disabled = workbenchBatch.size === 0;
      modalBatch.textContent = workbenchBatch.size > 0 ? `批量删除（${workbenchBatch.size}）` : '批量删除';
    }
    const modalDelete = $('#edit-modal-delete-current');
    if (modalDelete) {
      const showDelete = removable && Boolean(workbenchState.selectedId);
      modalDelete.hidden = !showDelete;
      modalDelete.disabled = !showDelete;
    }
    const allToggle = $('#workbench-select-all');
    if (allToggle) { allToggle.checked = all; allToggle.indeterminate = selected > 0 && !all; allToggle.disabled = ids.length === 0; }
  }

  function removeWorkbenchItems(ids, { keepModal = false } = {}) {
    const remove = new Set(ids.map(String));
    for (const id of remove) {
      workbenchBatch.delete(id);
      state.cart.delete(id);
      state.cartData.delete(id);
      metaBatch.selected.delete(id);
    }
    writeCart();
    workbenchState.items = workbenchState.items.filter((item) => !remove.has(item.id));
    state.bank.items = state.bank.items.filter((item) => !remove.has(item.id));
    workbenchState.total = Math.max(0, (Number(workbenchState.total) || 0) - remove.size);
    state.bank.total = Math.max(0, Number(state.bank.total) - remove.size);
    if (workbenchState.selectedId && remove.has(workbenchState.selectedId)) {
      if (keepModal && workbenchState.items.length > 0) {
        workbenchState.selectedId = null;
        workbenchState.item = null;
        workbenchState.original = null;
        workbenchState.dirty = false;
        workbenchState.source = emptyWorkbenchSource();
        renderWorkbenchSelected();
      } else {
        if (keepModal) closeWorkbenchModal(true, { silent: true });
        workbenchState.selectedId = null;
        workbenchState.item = null;
        workbenchState.original = null;
        workbenchState.dirty = false;
        workbenchState.source = { tex: '', saved: '', hash: '', dirty: false, seq: 0, auto: false, timer: 0, preview: null };
        renderWorkbenchSelected();
      }
    }
    renderWorkbenchList();
    updateEditModalChrome();
  }

  async function deleteWorkbenchItems(ids) {
    // 删除只允许针对已入库的 bank 题目；入库流程的暂存题请用「放弃本题 / 放弃批次」。
    if (workbenchState.adapter === 'staging') { showToast('暂存题请使用「放弃本题」移除，不能删除题库题目'); return; }
    const unique = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean))];
    if (unique.length === 0) return;
    const verb = unique.length === 1 ? `删除题目 ${unique[0]}` : `删除选中的 ${unique.length} 道题`;
    if (!window.confirm(`${verb}？\n题目会移入题库回收站 trash/，不会直接物理删除。`)) return;
    const button = $('#workbench-batch-delete');
    const modalBatch = $('#edit-modal-batch-delete');
    const modalCurrent = $('#edit-modal-delete-current');
    if (button) button.disabled = true;
    if (modalBatch) modalBatch.disabled = true;
    if (modalCurrent) modalCurrent.disabled = true;
    try {
      const result = await apiJson(`${API_PREFIX}/items/delete`, { method: 'POST', body: { ids: unique } });
      if (result.ok !== true) throw new Error(result.message || '删除失败');
      const removed = Array.isArray(result.removed) ? result.removed : [];
      const failed = Array.isArray(result.failed) ? result.failed : [];
      const modalOpen = isEditModalOpen() && workbenchState.adapter === 'bank';
      if (modalOpen) {
        const selectedDeleted = Boolean(workbenchState.selectedId && removed.includes(workbenchState.selectedId));
        removeWorkbenchItems(removed, { keepModal: true });
        if (failed.length > 0) showToast(`已删除 ${removed.length} 道，失败 ${failed.length} 道`);
        else showToast(`已删除 ${removed.length} 道题，可从 ${result.trash || 'trash/'} 恢复`);
        if (workbenchState.items.length === 0) {
          workbenchState.selectedId = null;
          workbenchState.item = null;
          workbenchState.original = null;
          workbenchState.dirty = false;
          workbenchState.source = emptyWorkbenchSource();
          renderWorkbenchList();
          renderWorkbenchSelected();
          updateEditBar();
          updateEditModalChrome();
          closeWorkbenchModal(true, { silent: true });
        } else if (selectedDeleted) {
          await editModalSelect(workbenchState.items[0].id, { open: false });
          updateEditBar();
        } else {
          renderWorkbenchSelected();
          updateEditModalChrome();
        }
        refreshDashboard({ silent: true });
        if (state.space === 'bank') void loadBank();
      } else {
        removeWorkbenchItems(removed);
        if (failed.length > 0) showToast(`已删除 ${removed.length} 道，失败 ${failed.length} 道`);
        else showToast(`已删除 ${removed.length} 道题，可从 ${result.trash || 'trash/'} 恢复`);
        await loadWorkbench();
        refreshDashboard({ silent: true });
        if (state.space === 'bank') void loadBank();
      }
    } catch (error) {
      showToast(`删除失败：${error?.message ?? error}`);
    } finally {
      syncWorkbenchBatchUI();
      updateEditModalChrome();
    }
  }

  function workbenchSetDirty(dirty) {
    workbenchState.dirty = Boolean(dirty);
    const save = $('#wb-save'); if (save) save.disabled = !workbenchState.selectedId || !dirty;
    updateEditBar();
  }

  function syncWorkbenchAnswerToggle() {
    const toggle = $('#workbench-show-answers');
    if (toggle) toggle.checked = state.showAnswers;
  }

  // 元数据下拉改为平铺单选项：隐藏 input 保留原 ID，事件与保存逻辑不变
  function workbenchStageOptions(track, current = '') {
    const values = track && INTAKE_STAGES[track] ? INTAKE_STAGES[track] : [...new Set(Object.values(INTAKE_STAGES).flat())];
    const box = $('[data-wb-chip-field="stage"]');
    const hidden = $('#wb-stage');
    if (hidden && current && !values.includes(current)) hidden.value = '';
    if (!box) return;
    const all = ['', ...values];
    box.innerHTML = all.map((value) => `<button type="button" class="meta-value-chip${(hidden?.value ?? '') === value ? ' is-current' : ''}" data-wb-chip data-wb-chip-field="stage" data-wb-chip-value="${escapeHtml(value)}">${value === '' ? '未标' : escapeHtml(value)}</button>`).join('');
  }

  function renderWorkbenchChipGroups() {
    const groups = {
      type: ['选择题', '实验题', '计算题', '填空题'],
      track: INTAKE_TRACKS,
      kind: ['理论', '实验'],
      difficulty: ['1', '2', '3', '4', '5'],
      review: ['未复核', '待订正', '已复核']
    };
    for (const [field, values] of Object.entries(groups)) {
      const box = $(`[data-wb-chip-field="${field}"]`);
      if (!box) continue;
      box.innerHTML = ['', ...values].map((value) => `<button type="button" class="meta-value-chip" data-wb-chip data-wb-chip-field="${field}" data-wb-chip-value="${escapeHtml(value)}">${value === '' ? '未标' : escapeHtml(value)}</button>`).join('');
    }
    workbenchStageOptions($('#wb-track')?.value ?? '', $('#wb-stage')?.value ?? '');
    syncWorkbenchChips();
  }

  function syncWorkbenchChips() {
    for (const field of ['type', 'track', 'stage', 'kind', 'difficulty', 'review']) {
      const value = $(`#wb-${field}`)?.value ?? '';
      $$(`[data-wb-chip-field="${field}"] [data-wb-chip]`).forEach((button) => {
        button.classList.toggle('is-current', button.dataset.wbChipValue === value);
      });
    }
  }

  // 知识点 / 章节树：分组 details + meta-tree-leaf 结构，配合 metaTreeState 缓存与筛选逻辑
  function renderWorkbenchTrees() {
    const data = metaTreeState.data;
    if (!data) return;
    const kpBox = $('#wb-kp-tree');
    if (kpBox) {
      const points = (data.knowledge?.points || []).filter((point) => point && point.id && point.name);
      const roots = new Map([['一轮', new Map()], ['二轮', new Map()], ['竞赛', new Map()]]);
      for (const point of points) {
        const root = metaKnowledgeRoot(point);
        const modules = roots.get(root) || new Map();
        const key = (point.path || [])[0] || '未分类';
        if (!modules.has(key)) modules.set(key, []);
        modules.get(key).push(point);
        roots.set(root, modules);
      }
      kpBox.innerHTML = [...roots.entries()].map(([root, modules]) => {
        const total = [...modules.values()].reduce((sum, list) => sum + list.length, 0);
        return `<details class="meta-tree-group meta-tree-root" data-wb-root="${escapeHtml(root)}"><summary>${escapeHtml(root)} <small>${total}</small></summary>${[...modules.entries()].map(([module, list]) => `<details class="meta-tree-group meta-tree-group--sub"><summary>${escapeHtml(module)} <small>${list.length}</small></summary>${list.map((point) => {
          const library = point.library || (/^C\d/.test(String(point.id)) ? 'competition' : 'points');
          return `<div class="meta-tree-leaf"><button type="button" data-wb-kp-id="${escapeHtml(point.id)}" data-wb-kp-name="${escapeHtml(point.name)}" data-wb-kp-path="${escapeHtml((point.path || []).join(' / '))}" data-wb-kp-library="${escapeHtml(library)}" title="${escapeHtml((point.path || []).join(' / '))}">${escapeHtml(point.name)}</button><small>${escapeHtml((point.path || []).slice(1).join(' / '))}</small></div>`;
        }).join('')}</details>`).join('')}</details>`;
      }).join('');
    }
    const catBox = $('#wb-cat-tree');
    if (catBox) {
      const books = Array.isArray(data.catalog?.books) ? data.catalog.books : [];
      catBox.innerHTML = books.map((book) => `<details class="meta-tree-group"><summary>${escapeHtml(book.name)}</summary>${(book.chapters || []).map((chapter) => `<details class="meta-tree-group meta-tree-group--sub"><summary>${escapeHtml(chapter.name)}</summary>${(chapter.sections || []).map((section) => {
        const path = [book.name, chapter.name, section.name];
        return `<div class="meta-tree-leaf"><button type="button" data-wb-cat-id="${escapeHtml(section.id)}" data-wb-cat-name="${escapeHtml(section.name)}" data-wb-cat-path="${escapeHtml(path.join(' / '))}" title="${escapeHtml(path.join(' / '))}">${escapeHtml(section.name)}</button></div>`;
      }).join('')}</details>`).join('')}</details>`).join('');
    }
    markWorkbenchTrees();
  }

  function markWorkbenchTrees() {
    const item = workbenchState.item;
    if (!item) return;
    const kpIds = new Set((item.knowledge || []).map((entry) => entry.id));
    const catIds = new Set((item.catalog || []).map((entry) => entry.id));
    const mark = (selector, ids) => {
      $$(selector).forEach((button) => {
        const on = ids.has(button.dataset.wbKpId || button.dataset.wbCatId);
        button.classList.toggle('is-current', on);
        if (on) {
          let group = button.closest('details');
          while (group) { group.open = true; group = group.parentElement?.closest('details') || null; }
        }
      });
    };
    mark('#wb-kp-tree [data-wb-kp-id]', kpIds);
    mark('#wb-cat-tree [data-wb-cat-id]', catIds);
  }

  function switchEditPane(name) {
    $$('#edit-preview-tabs [data-edit-pane]').forEach((button) => {
      const active = button.dataset.editPane === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    $$('[data-edit-pane-body]').forEach((pane) => { pane.hidden = pane.dataset.editPaneBody !== name; });
  }

  function renderWorkbenchSelected() {
    const item = workbenchState.item;
    const empty = $('#workbench-empty');
    const editor = $('#workbench-editor');
    if (!item) { if (empty) empty.hidden = false; if (editor) editor.hidden = true; return; }
    if (empty) empty.hidden = true; if (editor) editor.hidden = false;
    const card = $('#workbench-selected-card');
    if (card) card.innerHTML = `<div class="workbench-current-head"><span class="q-card-id">${escapeHtml(item.id)}</span>${renderQuestionTypeChip(item)}</div>${renderQuestionMeta(item)}`;
    const value = (id) => $(`#${id}`);
    if (value('wb-board')) value('wb-board').value = item.board ?? '高中物理';
    if (value('wb-type')) value('wb-type').value = item.type ?? '选择题';
    if (value('wb-track')) value('wb-track').value = item.track ?? '';
    if (value('wb-kind')) value('wb-kind').value = item.kind ?? '';
    if (value('wb-difficulty')) value('wb-difficulty').value = item.difficulty == null ? '' : String(item.difficulty);
    if (value('wb-review')) value('wb-review').value = item.review ?? '';
    if (value('wb-source')) value('wb-source').value = item.source ?? '';
    if (value('wb-review-note')) value('wb-review-note').value = item.reviewNote ?? '';
    if (value('wb-tags')) value('wb-tags').value = Array.isArray(item.tags) ? item.tags.join('，') : '';
    if (value('wb-answer')) value('wb-answer').value = item.answer ?? '';
    if (value('wb-analysis')) value('wb-analysis').value = item.analysis ?? '';
    workbenchStageOptions(item.track ?? '', item.stage ?? '');
    const chips = $('#wb-kp-chips');
    if (chips) chips.innerHTML = Array.isArray(item.knowledge) && item.knowledge.length > 0
      ? item.knowledge.map((point, index) => `<span class="kp-chip" title="${escapeHtml([knowledgeGroupLabel(point), ...(point.path ?? [])].filter(Boolean).join(' / '))}">${escapeHtml(point.name ?? point.id ?? '')}<button type="button" data-wb-kp-remove="${index}" aria-label="移除知识点">×</button></span>`).join('')
      : '<span class="fineprint">暂无知识点</span>';
    const catalogChips = $('#wb-catalog-chips'); if (catalogChips) catalogChips.innerHTML = catalogChipsHtml(item.catalog ?? []);
    syncWorkbenchChips();
    markWorkbenchTrees();
    workbenchSetDirty(workbenchState.dirty);
    switchWorkbenchTab(workbenchState.tab || 'meta');
    syncWorkbenchAnswerToggle();
    updateWorkbenchSolveButton();
  }

  function switchWorkbenchTab(name) {
    const editor = $('#workbench-editor');
    const buttons = $$('#workbench-tabs [data-wb-tab]');
    if (buttons.length === 0) return;
    const next = buttons.some((button) => button.dataset.wbTab === name) ? name : 'meta';
    workbenchState.tab = next;
    for (const button of buttons) {
      const active = button.dataset.wbTab === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    }
    $$('#workbench-editor .workbench-panel').forEach((panel) => { panel.hidden = panel.dataset.wbPanel !== next; });
    if (editor) editor.dataset.wbTabActive = next;
  }

  function selectWorkbench(id) {
    if (!id) return;
    void editModalSelect(id, { open: !isEditModalOpen() });
  }

  /**
   * 从题库卡片「编辑」按钮跳进来：按题号筛选 + 直接进入编辑状态。
   *
   * 与手动去编辑页搜索不同，这里一次做完三件事：
   *   1. 把题号填进编辑页搜索框并写入 filters（navigate 触发的 loadWorkbench 会带上 q=题号）；
   *   2. 分页复位到第 1 页（否则可能停在第 7 页，搜到的唯一一题根本不在当前页）；
   *   3. 切到 manage/edit 面板后选中这道题、加载正文、刷新预览。
   *
   * selectWorkbench() 会先从 workbenchState.items 找、找不到再退回 state.bank.items；
   * 题库页已经把题目读进 bank.items，所以即使异步列表还没回来也能立刻选中。
   */
  function openWorkbenchFor(id) {
    if (!id) return;
    void openBankEditModal([String(id)], String(id));
  }

  /**
   * 清除当前编辑题目：回到「从左侧选择一道题」的干净空态。
   * - 有未保存改动时弹三选对话框：保存并清除 / 放弃修改并清除 / 取消；
   * - 「保存并清除」复用 saveWorkbenchAll（同时覆盖源码 tex 与元数据），保存失败则中止清除；
   * - 清除会一并清空搜索框/筛选、复位分页（与 openWorkbenchFor 的自动填题号对称）。
   */
  async function clearWorkbench() {
    if (!workbenchState.selectedId) return;
    const id = workbenchState.selectedId;
    const source = workbenchState.source;
    const texDirty = Boolean(source?.dirty);
    const metaDirty = Boolean(workbenchState.dirty);
    if (texDirty || metaDirty) {
      const choice = await askChoice({
        title: '有未保存的修改',
        hint: `题目 ${id} 的${[texDirty ? '源码' : '', metaDirty ? '元数据' : ''].filter(Boolean).join('与')}尚未保存。清除前要如何处理？`,
        choices: [
          { value: 'save', label: '保存并清除', kind: 'primary' },
          { value: 'discard', label: '放弃修改并清除' },
          { value: 'cancel', label: '取消' }
        ]
      });
      if (choice === 'cancel') return;
      if (choice === 'save') {
        await saveWorkbenchAll();
        // 保存未彻底完成（源码或元数据仍有 dirty）时中止，避免丢数据。
        if (workbenchState.source?.dirty || workbenchState.dirty) {
          showToast('仍有修改未保存，已取消清除');
          return;
        }
      }
    }
    // 停掉源码自动预览与求解轮询，避免清除后回写。
    window.clearTimeout(source?.timer);
    workbenchSolveReset();

    workbenchState.selectedId = null;
    workbenchState.item = null;
    workbenchState.original = null;
    workbenchState.dirty = false;
    workbenchState.source = { tex: '', saved: '', hash: '', dirty: false, seq: 0, auto: false, timer: 0, preview: null };
    workbenchState.tab = 'meta';
    switchWorkbenchTab('meta');

    // 清空搜索框与全部筛选控件，与内部 filters 同步后再复位分页。
    workbenchState.filters = { search: '', track: '', stage: '', kind: '', review: '', answerSource: '', type: 'all' };
    workbenchState.page = 1;
    const search = $('#workbench-search'); if (search) search.value = '';
    for (const sel of ['#workbench-track','#workbench-stage','#workbench-kind','#workbench-review','#workbench-answer-source','#workbench-type']) {
      const node = $(sel); if (node) node.value = sel === '#workbench-type' ? 'all' : '';
    }
    const tex = $('#wb-tex'); if (tex) tex.value = '';
    const preview = $('#wb-katex-preview'); if (preview) preview.innerHTML = '';
    const xelatex = $('#wb-xelatex-preview'); if (xelatex) xelatex.innerHTML = '';
    const autoPreview = $('#wb-auto-preview'); if (autoPreview) autoPreview.checked = false;
    workbenchTexStatus('未修改');
    updateEditBar();

    closeWorkbenchModal(true);
    renderWorkbenchList();
    renderWorkbenchSelected();
    updateEditBar();
    workbenchTexStatus('未修改');
    void loadWorkbench();
    showToast(`已清除编辑 · ${id}`);
  }

  // P0 常驻工作台：上一题 / 下一题（按当前页列表顺序）
  function editStep(delta) {
    const items = Array.isArray(workbenchState.items) ? workbenchState.items : [];
    if (items.length === 0) { showToast('暂无可编辑题目'); return; }
    const index = items.findIndex((entry) => entry.id === workbenchState.selectedId);
    const next = index < 0 ? 0 : Math.min(items.length - 1, Math.max(0, index + delta));
    const target = items[next];
    if (!target || target.id === workbenchState.selectedId) return;
    selectWorkbench(target.id);
  }

  // P0 常驻工作台：未保存标记与页码
  function updateEditBar() {
    const items = Array.isArray(workbenchState.items) ? workbenchState.items : [];
    const index = items.findIndex((entry) => entry.id === workbenchState.selectedId);
    setText('wb-pos', workbenchState.selectedId && index >= 0 ? `${index + 1} / ${items.length}` : `— / ${items.length}`);
    const dirty = Boolean(workbenchState.dirty || workbenchState.source?.dirty);
    const flag = $('#wb-dirty'); if (flag) flag.hidden = !dirty;
    const save = $('#wb-save-all'); if (save) save.disabled = !workbenchState.selectedId || !dirty;
    const clear = $('#wb-clear'); if (clear) clear.disabled = !workbenchState.selectedId;
  }

  // P0 常驻工作台：一次写入源码与元数据，复用两个既有保存函数，接口零改动
  async function saveWorkbenchAll() {
    const item = workbenchState.item;
    const source = workbenchState.source;
    if (!item || !workbenchState.selectedId) { showToast('请先选择一道题目'); return { specFixed: 0, specWarnings: [] }; }
    const texDirty = Boolean(source?.dirty);
    const metaDirty = Boolean(workbenchState.dirty);
    if (!texDirty && !metaDirty) { showToast('没有需要保存的修改'); return { specFixed: 0, specWarnings: [] }; }
    const button = $('#wb-save-all'); if (button) button.disabled = true;
    const failed = [];
    let specFixed = 0;
    let specWarnings = [];
    if (texDirty) {
      try {
        const saved = await saveWorkbenchTex();
        if (source.dirty) failed.push('源码');
        specFixed += Number(saved?.specFixed) || 0;
        if (Array.isArray(saved?.specWarnings)) specWarnings = saved.specWarnings;
      }
      catch { failed.push('源码'); }
    }
    if (metaDirty) {
      try { await saveWorkbench({ silentToast: true }); if (workbenchState.dirty) failed.push('元数据'); }
      catch { failed.push('元数据'); }
    }
    updateEditBar();
    if (failed.length) showToast(`保存失败：${failed.join('、')}，请重试`);
    else showToast('源码与元数据已全部保存' + specNoticeSuffix({ specFixed, specWarnings }));
    return { specFixed, specWarnings };
  }

  async function loadWorkbench() {
    workbenchState.loading = true; workbenchState.error = null; renderWorkbenchList();
    try {
      const result = await apiJson(`${API_V2}/items?${workbenchQuery()}&include=texts`);
      if (result.ok !== true) throw new Error(result.message || '题库读取失败');
      workbenchState.items = Array.isArray(result.items) ? result.items : [];
      if (result.texts && typeof result.texts === 'object') state.bank.texts = { ...state.bank.texts, ...result.texts };
      workbenchState.total = Number(result.total) || 0;
      workbenchState.page = Number(result.page) || 1;
      workbenchState.pages = Number(result.pages) || 1;
      rememberPage('workbench', workbenchState.page);
      workbenchState.facets = result.facets ?? workbenchState.facets;
      renderWorkbenchFacets();
    } catch (error) {
      workbenchState.error = String(error?.message ?? error);
      workbenchState.items = [];
    } finally { workbenchState.loading = false; renderWorkbenchList(); }
  }

  const catalogPicker = { data: null, candidates: [], input: null, list: null, chips: null, get: null, set: null };
  function catalogLeaves() {
    const out = [];
    for (const book of state.filterTrees.catalog?.books ?? []) {
      for (const chapter of book.chapters ?? []) {
        for (const section of chapter.sections ?? []) {
          out.push({ id: section.id, name: section.name, path: [book.name, chapter.name, section.name] });
        }
      }
    }
    return out;
  }
  async function catalogEnsure() {
    if (!state.filterTrees.catalog) await loadFilterTrees();
    return catalogLeaves();
  }
  function catalogChipsHtml(list) {
    return (Array.isArray(list) ? list : []).map((node, index) => `<span class="kp-chip" title="${escapeHtml((node.path ?? []).join(' / '))}">${escapeHtml(node.name ?? node.id ?? '')}<button type="button" data-catalog-remove="${index}" aria-label="移除章节">×</button></span>`).join('');
  }
  function catalogPosition(input, list) {
    if (!input || !list || list.hidden) return;
    const rect = input.getBoundingClientRect();
    const width = Math.max(260, rect.width);
    list.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
    list.style.width = `${Math.min(width, window.innerWidth - 24)}px`;
    list.style.maxHeight = `${Math.max(96, Math.min(320, rect.top - 12))}px`;
    const actual = Math.min(list.scrollHeight, Math.max(96, Math.min(320, rect.top - 12)));
    list.style.top = `${Math.max(8, rect.top - actual - 6)}px`;
  }
  function catalogRenderList(term) {
    const list = catalogPicker.list;
    if (!list) return;
    const query = String(term ?? '').trim().toLowerCase();
    if (query === '') { list.hidden = true; catalogPicker.candidates = []; return; }
    const leaves = catalogLeaves().filter((node) => [node.name, ...(node.path ?? [])].join(' ').toLowerCase().includes(query)).slice(0, 30);
    catalogPicker.candidates = leaves;
    list.hidden = false;
    list.innerHTML = leaves.length === 0 ? '<p class="fineprint">没有匹配章节</p>' : leaves.map((node, index) => `<button type="button" class="kp-option" data-catalog-index="${index}"><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml((node.path ?? []).slice(0, -1).join(' · '))}</small></button>`).join('');
    catalogPosition(catalogPicker.input, list);
    requestAnimationFrame(() => catalogPosition(catalogPicker.input, list));
  }
  function catalogRenderChips() {
    if (!catalogPicker.chips) return;
    catalogPicker.chips.innerHTML = catalogChipsHtml(catalogPicker.get?.() ?? []);
  }
  function bindCatalogPicker(inputId, listId, chipsId, get, set) {
    const input = $(`#${inputId}`); const list = $(`#${listId}`); const chips = $(`#${chipsId}`);
    if (!input || !list || !chips) return;
    const open = async () => {
      catalogPicker.input = input; catalogPicker.list = list; catalogPicker.chips = chips; catalogPicker.get = get; catalogPicker.set = set;
      try { await catalogEnsure(); } catch { /* ignore */ }
      catalogRenderChips(); catalogRenderList(input.value);
    };
    input.addEventListener('focus', () => { void open(); });
    input.addEventListener('input', () => { void open(); });
    input.addEventListener('blur', () => window.setTimeout(() => { list.hidden = true; }, 150));
    list.addEventListener('mousedown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[data-catalog-index]'); if (!button) return;
      const node = catalogPicker.candidates[Number(button.dataset.catalogIndex)]; if (!node) return;
      const current = Array.isArray(get()) ? [...get()] : [];
      if (!current.some((entry) => entry.id === node.id)) current.push({ id: node.id, name: node.name, path: node.path });
      set(current); input.value = ''; list.hidden = true; catalogRenderChips();
    });
    chips.addEventListener('click', (event) => {
      const button = event.target.closest('[data-catalog-remove]'); if (!button) return;
      const current = Array.isArray(get()) ? [...get()] : [];
      current.splice(Number(button.dataset.catalogRemove), 1); set(current); catalogRenderChips();
    });
    catalogRenderChips();
  }

  function workbenchPatch() {
    const read = (id) => $(`#${id}`)?.value ?? '';
    const difficulty = read('wb-difficulty');
    return {
      board: read('wb-board').trim() || '高中物理', type: read('wb-type'), track: read('wb-track'), stage: read('wb-stage'), kind: read('wb-kind'),
      difficulty: difficulty === '' ? null : Number(difficulty), review: read('wb-review'),
      source: read('wb-source').trim(), reviewNote: read('wb-review-note').trim(),
      tags: read('wb-tags').split(/[，,]/).map((tag) => tag.trim()).filter(Boolean),
      answer: read('wb-answer'), analysis: read('wb-analysis'),
      knowledge: Array.isArray(workbenchState.item?.knowledge) ? workbenchState.item.knowledge : [],
      catalog: Array.isArray(workbenchState.item?.catalog) ? workbenchState.item.catalog : []
    };
  }

  function knowledgeGroupLabel(point) {
    return String(point?.root ?? point?.board ?? '').replace(/复习$/, '').trim();
  }

  async function workbenchKpData() {
    if (workbenchState.kpData) return workbenchState.kpData;
    const result = await apiJson(`${API_PREFIX}/knowledge-points`);
    workbenchState.kpData = result.ok === true && Array.isArray(result.points) ? result.points : [];
    return workbenchState.kpData;
  }

  function renderWorkbenchKpResults(query) {
    const box = $('#wb-kp-results');
    if (!box) return;
    const term = String(query ?? '').trim().toLowerCase();
    if (term === '') { box.hidden = true; box.innerHTML = ''; return; }
    const points = (workbenchState.kpData ?? []).filter((point) => [point.name, point.id, point.root, point.board, ...(point.path ?? [])].join(' ').toLowerCase().includes(term));
    box.hidden = false;
    box.innerHTML = points.length === 0
      ? '<p class="fineprint">没有匹配知识点</p>'
      : points.slice(0, 20).map((point, index) => `<button type="button" class="workbench-kp-option" data-wb-kp-index="${index}"><strong>${escapeHtml(point.name ?? point.id ?? '')}</strong><small>${escapeHtml([knowledgeGroupLabel(point), ...(point.path ?? [])].filter(Boolean).join(' · '))}</small></button>`).join('');
    box.dataset.points = JSON.stringify(points.slice(0, 20));
  }

  async function showWorkbenchKpResults(query) {
    try { await workbenchKpData(); renderWorkbenchKpResults(query); }
    catch { const box = $('#wb-kp-results'); if (box) { box.hidden = false; box.innerHTML = '<p class="fineprint">知识点库读取失败</p>'; } }
  }

  window.__workbenchClose = () => closeWorkbenchModal(false);
  /** 首页「题目核对」卡片入口：把当前批次一次性载入编辑框，并在保存时自动标记已复核。 */
  window.__pbOpenReviewModal = (ids, focusId) => openBankEditModal(ids, focusId, { reviewCard: true });

  function isEditModalOpen() {
    const modal = $('#edit-modal');
    return Boolean(modal && !modal.hidden && (modal.open || modal.hasAttribute('open')));
  }

  function emptyWorkbenchSource() {
    return { tex: '', saved: '', hash: '', dirty: false, seq: 0, auto: false, timer: 0, preview: null };
  }

  function stagingToWorkbench(item) {
    const meta = item?.meta && typeof item.meta === 'object' ? item.meta : {};
    return {
      ...meta,
      id: item.id,
      title: item.title || '',
      excerpt: item.excerpt || '',
      answer: meta.answer ?? '',
      analysis: meta.analysis ?? '',
      assets: Array.isArray(item.assets) ? item.assets : [],
      figs: Array.isArray(item.figs) ? item.figs : [],
      // 扫描判重命中的覆盖目标：编辑卡片据此提示「已重复」并决定覆盖 / 跳过。
      overwriteTarget: typeof item.overwriteTarget === 'string' && item.overwriteTarget !== '' ? item.overwriteTarget : null,
      _tex: typeof item.tex === 'string' ? item.tex : undefined,
      assetScope: 'staging',
      assetRoot: item.assetRoot || undefined
    };
  }

  /** 暂存编辑卡片：重复题提示条（扫描判重命中时显示，覆盖/跳过动作都在编辑卡片内完成）。 */
  function renderEditDupBanner() {
    const box = $('#edit-dup-banner');
    if (!box) return;
    const item = workbenchState.item;
    const target = workbenchState.adapter === 'staging' && item ? String(item.overwriteTarget || '') : '';
    if (!target) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    // 重绘前若正悬停在旧胶囊上，先收起预览，避免 DOM 替换后残留浮窗。
    const hovered = box.querySelector('[data-dup-id]');
    if (hovered && trayPreviewId && hovered.dataset.dupId === trayPreviewId) hideTrayPreview();
    const known = state.bank.items.find((entry) => entry.id === target) ?? null;
    const tip = known?.excerpt ? `（${String(known.excerpt).slice(0, 28)}）` : '';
    box.hidden = false;
    box.innerHTML = `<span class="edit-dup-badge">已重复</span>`
      + `<span class="edit-dup-text">与题库题 <span class="edit-dup-target" data-dup-id="${escapeHtml(target)}" title="悬停预览原题">${escapeHtml(target)}</span> 内容重复${escapeHtml(tip)}；请选择覆盖已有题或跳过重复。</span>`
      + `<span class="edit-dup-actions">`
      + `<button class="btn btn--primary btn--sm" type="button" data-edit-dup-action="overwrite">覆盖已有题</button>`
      + `<button class="btn btn--ghost btn--sm" type="button" data-edit-dup-action="skip">跳过重复</button>`
      + `</span>`;
  }

  function updateEditModalChrome() {
    const staging = workbenchState.adapter === 'staging';
    const currentDup = staging && Boolean(workbenchState.item?.overwriteTarget);
    const items = workbenchState.items;
    const index = items.findIndex((entry) => entry.id === workbenchState.selectedId);
    const title = $('#edit-modal-title');
    if (title) title.textContent = staging ? '编辑确认 · 暂存入库' : '编辑题目';
    const sub = $('#edit-modal-sub');
    if (sub) {
      sub.textContent = staging
        ? `批次 ${workbenchState.batchId || '—'} · 暂存 ${items.length} 题 · 确认后写入题库${workbenchState.batchSource?.name ? ` · 来源 ${workbenchState.batchSource.name}` : ''}`
        : `已入库题目 · ${items.length} 题`;
    }
    const confirm = $('#edit-modal-confirm');
    if (confirm) confirm.textContent = staging ? (currentDup ? '覆盖已有题' : '确认入库') : '保存修改';
    const discard = $('#edit-modal-discard');
    if (discard) discard.hidden = !staging;
    const deleteCurrent = $('#edit-modal-delete-current');
    if (deleteCurrent) deleteCurrent.hidden = staging || !workbenchState.selectedId;
    const batchDelete = $('#edit-modal-batch-delete');
    if (batchDelete) batchDelete.hidden = staging;
    const hint = $('#edit-modal-hint');
    if (hint) hint.textContent = staging
      ? (currentDup ? '已重复：覆盖会更新原题；跳过只移除暂存题，不写入题库' : '逐题确认；关闭后暂存批次保留 24 小时')
      : '保存当前题目的源码与元数据';
    const pos = $('#edit-modal-pos');
    if (pos) pos.textContent = index >= 0 ? `${index + 1} / ${items.length}` : `— / ${items.length}`;
    const prev = $('#edit-modal-prev'); if (prev) prev.disabled = index <= 0;
    const next = $('#edit-modal-next'); if (next) next.disabled = index < 0 || index >= items.length - 1;
    const modal = $('#edit-modal');
    if (modal) { modal.dataset.adapter = workbenchState.adapter; modal.dataset.count = String(items.length); modal.dataset.duplicate = currentDup ? '1' : ''; }
    renderEditDupBanner();
    syncWorkbenchBatchUI();
  }

  async function editModalSelect(id, { open = false } = {}) {
    if (!id) return;
    if (workbenchState.selectedId && workbenchState.selectedId !== id && (workbenchState.dirty || workbenchState.source?.dirty)) {
      if (!window.confirm('当前题目有未保存修改，切换会丢失。继续？')) return;
    }
    const item = workbenchState.items.find((entry) => entry.id === id)
      ?? state.bank.items.find((entry) => entry.id === id)
      ?? null;
    if (!item) return;
    workbenchState.selectedId = id;
    workbenchState.item = JSON.parse(JSON.stringify(item));
    workbenchState.original = { answer: workbenchState.item.answer ?? '', analysis: workbenchState.item.analysis ?? '', answerSource: workbenchState.item.answerSource ?? '' };
    workbenchState.dirty = false;
    workbenchSolveReset();
    renderWorkbenchList(); renderWorkbenchSelected(); updateEditBar(); updateEditModalChrome();
    if (open) await openWorkbenchModal();
    else if (isEditModalOpen()) await loadWorkbenchSource();
    if (workbenchState.adapter === 'bank') {
      void ensureItemText(id).then(() => { if (workbenchState.selectedId === id && isEditModalOpen()) renderWorkbenchSelected(); });
    }
  }

  async function openBankEditModal(ids, focusId, options = {}) {
    const unique = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean))];
    if (unique.length === 0) { showToast('请先选择要编辑的题目'); return; }
    editModalState.trigger = document.activeElement;
    try {
      const res = await apiJson(`${API_PREFIX}/items?ids=${encodeURIComponent(unique.join(','))}&pageSize=200`);
      const found = new Map((Array.isArray(res.items) ? res.items : []).map((item) => [item.id, item]));
      const items = unique.map((id) => found.get(id) ?? state.bank.items.find((item) => item.id === id) ?? null).filter(Boolean);
      if (items.length === 0) { showToast('未找到所选题目'); return; }
      workbenchState.adapter = 'bank';
      workbenchState.batchId = '';
      workbenchState.batchSource = null;
      workbenchState.reviewCard = options?.reviewCard === true;
      workbenchBatch.clear();
      workbenchState.items = items.map((item) => JSON.parse(JSON.stringify(item)));
      workbenchState.total = workbenchState.items.length;
      workbenchState.pages = 1;
      workbenchState.page = 1;
      workbenchState.loading = false;
      workbenchState.error = null;
      workbenchState.selectedId = null;
      renderWorkbenchList();
      const focus = workbenchState.items.some((item) => item.id === focusId) ? focusId : workbenchState.items[0].id;
      await editModalSelect(focus, { open: true });
    } catch (error) {
      showToast(`打开编辑框失败：${error?.message ?? error}`);
    }
  }

  async function openStagingBatch(batchId, focusItemId) {
    if (!batchId) return;
    editModalState.trigger = document.activeElement;
    try {
      const list = await apiJson(`${API_PREFIX}/staging/batches`);
      const batch = (Array.isArray(list.batches) ? list.batches : []).find((entry) => entry.id === batchId);
      if (!batch || !Array.isArray(batch.items) || batch.items.length === 0) {
        showToast('暂存批次不存在或已过期');
        void loadStagingTrack();
        return;
      }
      const fullItems = [];
      for (const summary of batch.items) {
        const got = await apiJson(`${API_PREFIX}/staging/item?id=${encodeURIComponent(summary.id)}`);
        if (got.ok === true && got.item) fullItems.push(got.item);
      }
      if (fullItems.length === 0) { showToast('暂存批次已为空'); void loadStagingTrack(); return; }
      workbenchState.adapter = 'staging';
      workbenchState.batchId = batch.id;
      workbenchState.batchSource = batch.source ?? null;
      workbenchState.reviewCard = false;
      workbenchBatch.clear();
      workbenchState.items = fullItems.map((item) => stagingToWorkbench(item));
      workbenchState.total = workbenchState.items.length;
      workbenchState.pages = 1;
      workbenchState.page = 1;
      workbenchState.loading = false;
      workbenchState.error = null;
      workbenchState.selectedId = null;
      renderWorkbenchList();
      const focus = workbenchState.items.some((item) => item.id === focusItemId) ? focusItemId : workbenchState.items[0].id;
      await editModalSelect(focus, { open: true });
    } catch (error) {
      showToast(`打开暂存批次失败：${error?.message ?? error}`);
    }
  }

  async function openWorkbenchModal() {
    if (!workbenchState.item) return;
    const modal = $('#edit-modal');
    if (!modal) return;
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) {
      try { modal.showModal(); } catch { modal.setAttribute('open', ''); }
    } else {
      modal.setAttribute('open', '');
    }
    updateEditModalChrome();
    void loadWorkbenchProviders();
    void loadMetaTreeData().then(() => renderWorkbenchTrees()).catch((error) => showToast(`知识点/章节读取失败：${error?.message ?? error}`));
    await loadWorkbenchSource();
  }

  /** 回到入库页时确保当前激活的「智能入库」框选面板可见（防止换图借用归位后遗留 hidden 造成空白）。 */
  function ensureManageCropPanelVisible() {
    if (state.space !== 'manage' || state.smartTab !== 'crop') return;
    if (figReplaceState.open) return;
    const shell = $('#smart-intake-crop-panel');
    if (!shell) return;
    const panel = shell.closest('[data-manage-panel="crop"]');
    if (!panel || panel.hidden) return;
    shell.hidden = false;
  }

  /** 题库页当前可见时立即重绘题卡（保存元数据/源码、确认入库后无需刷新页面）。 */
  function refreshBankCardsIfVisible() {
    if (state.space !== 'bank') return;
    try { renderBank(); } catch { /* ignore */ }
  }

  function closeWorkbenchModal(force = false, options = {}) {
    const modal = $('#edit-modal');
    const source = workbenchState.source;
    const dirty = Boolean((source && source.dirty) || workbenchState.dirty);
    if (!force && dirty && !window.confirm('当前有未保存的题目源码或元数据，关闭会丢失修改。继续？')) return;
    if (figReplaceState.open) closeFigureReplace();
    window.clearTimeout(source?.timer);
    if (!force && workbenchState.adapter === 'staging' && workbenchState.batchId) {
      void apiJson(`${API_PREFIX}/staging/batches/close`, { method: 'POST', body: { id: workbenchState.batchId } })
        .then(() => { if (!options.silent) showToast('暂存批次已保留 24 小时，可在入库页继续编辑'); })
        .catch(() => {});
    }
    if (modal) {
      if (typeof modal.close === 'function' && modal.open) { try { modal.close(); } catch { /* ignore */ } }
      modal.removeAttribute('open');
      modal.hidden = true;
    }
    ensureManageCropPanelVisible();
    workbenchState.reviewCard = false;
    try { editModalState.trigger?.focus?.(); } catch { /* ignore */ }
    if (!options.silent) void loadStagingTrack();
  }

  function editModalStep(delta) {
    const items = Array.isArray(workbenchState.items) ? workbenchState.items : [];
    if (items.length === 0) return;
    const index = items.findIndex((entry) => entry.id === workbenchState.selectedId);
    const next = Math.min(items.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta));
    const target = items[next];
    if (!target || target.id === workbenchState.selectedId) return;
    void editModalSelect(target.id, { open: false });
  }

  async function editModalConfirm() {
    if (!workbenchState.item) return;
    const button = $('#edit-modal-confirm');
    if (button) button.disabled = true;
    try {
      let specResult = { specFixed: 0, specWarnings: [] };
      if (workbenchState.dirty || workbenchState.source?.dirty) {
        specResult = await saveWorkbenchAll();
        if (workbenchState.dirty || workbenchState.source?.dirty) {
          showToast('仍有修改未保存，已取消确认');
          return;
        }
      }
      if (workbenchState.adapter !== 'staging') {
        refreshDashboard({ silent: true });
        refreshBankCardsIfVisible();
        showToast(`已保存修改 · ${workbenchState.selectedId}${specNoticeSuffix(specResult)}`);
        closeWorkbenchModal(true, { silent: true });
        return;
      }
      const id = workbenchState.selectedId;
      const confirmBody = { id };
      if (workbenchState.item?.overwriteTarget) confirmBody.overwriteTarget = workbenchState.item.overwriteTarget;
      const result = await apiJson(`${API_PREFIX}/staging/item/confirm`, { method: 'POST', body: confirmBody });
      if (result.ok !== true) {
        if (result.action === 'duplicate' || result.code === 'duplicate' || result.data?.action === 'duplicate') {
          showToast(result.message || '题库中已存在相同题目，未重复入库');
          return;
        }
        throw new Error(result.message || result.error || '确认入库失败');
      }
      const actionText = result.action === 'overwrite' ? '已覆盖入库' : (result.action === 'update' ? '已保存修改' : '已正式入库');
      showToast(`${actionText} · ${result.id || ''}${specNoticeSuffix(result)}`);
      workbenchState.items = workbenchState.items.filter((entry) => entry.id !== id);
      workbenchState.selectedId = null;
      workbenchState.item = null;
      workbenchState.original = null;
      workbenchState.dirty = false;
      workbenchState.source = emptyWorkbenchSource();
      configCache = null;
      refreshDashboard({ silent: true });
      // 无论当前是否在题库页都刷新题库缓存/题卡，切回题库或后台可见题卡即时反映入库结果。
      void loadBank();
      void loadStagingTrack();
      if (workbenchState.items.length === 0) {
        workbenchState.batchId = '';
        workbenchState.batchSource = null;
        renderWorkbenchList();
        renderWorkbenchSelected();
        updateEditBar();
        closeWorkbenchModal(true, { silent: true });
        return;
      }
      renderWorkbenchList();
      await editModalSelect(workbenchState.items[0].id, { open: false });
    } catch (error) {
      if (error?.code === 'duplicate') showToast(error.message || '题库中已存在相同题目');
      else showToast(`确认入库失败：${error?.message ?? error}`);
    } finally {
      if (button) button.disabled = false;
      updateEditModalChrome();
    }
  }

  async function editModalDiscard(options = {}) {
    if (!workbenchState.item) return;
    const id = workbenchState.selectedId;
    if (workbenchState.adapter !== 'staging') { closeWorkbenchModal(); return; }
    if (options.confirm !== false && !window.confirm(`放弃暂存题 ${id}？该题不会写入题库。`)) return;
    try {
      const result = await apiJson(`${API_PREFIX}/staging/item/discard`, { method: 'POST', body: { id } });
      if (result.ok !== true) throw new Error(result.message || result.error || '放弃失败');
      showToast(options.skipLabel || `已放弃暂存题 · ${id}`);
      workbenchState.items = workbenchState.items.filter((entry) => entry.id !== id);
      workbenchState.selectedId = null;
      workbenchState.item = null;
      workbenchState.original = null;
      workbenchState.dirty = false;
      workbenchState.source = emptyWorkbenchSource();
      renderWorkbenchList();
      void loadStagingTrack();
      if (workbenchState.items.length === 0) {
        workbenchState.batchId = '';
        workbenchState.batchSource = null;
        renderWorkbenchSelected();
        updateEditBar();
        closeWorkbenchModal(true, { silent: true });
        return;
      }
      await editModalSelect(workbenchState.items[0].id, { open: false });
    } catch (error) {
      showToast(`放弃失败：${error?.message ?? error}`);
    }
  }

  function stagingRemaining(expiresAt) {
    const deadline = Date.parse(expiresAt || '');
    if (!Number.isFinite(deadline)) return '—';
    const ms = Math.max(0, deadline - Date.now());
    const hours = Math.floor(ms / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    return `${hours} 小时 ${minutes} 分`;
  }

  /** 待确认暂存抽屉：列表在抽屉内展示，顶部按钮只显示待确认题数徽标。 */
  function renderStagingTrack(batches) {
    const box = $('#staging-track');
    const countNode = $('#staging-drawer-count');
    const openBtn = $('#staging-drawer-open');
    const list = Array.isArray(batches) ? batches : [];
    const totalItems = list.reduce((sum, batch) => sum + (Array.isArray(batch.items) ? batch.items.length : 0), 0);
    if (countNode) countNode.textContent = String(totalItems);
    if (openBtn) {
      openBtn.disabled = list.length === 0;
      openBtn.classList.toggle('has-items', list.length > 0);
      openBtn.title = list.length === 0 ? '暂无待确认暂存题' : `查看 ${list.length} 个暂存批次（共 ${totalItems} 题）`;
    }
    if (!box) return;
    if (list.length === 0) {
      box.innerHTML = '<p class="staging-drawer-empty">暂无待确认暂存题。识别完成或关闭编辑框后，暂存题会保留 24 小时，确认后才正式写入题库。</p>';
      return;
    }
    const kindLabel = { image: '整页框选', tex: 'TeX 扫描', pdf_full: '整份 PDF 识别', image_full: '整张图片识别', selection: '框选区域识别', docx: 'Word 文档', pdf: 'PDF 文档', word: 'Word 文档' };
    box.innerHTML = `<div class="stg-track-list">${list.map((batch) => `<article class="stg-batch-card" data-stg-expires="${escapeHtml(batch.expiresAt || '')}">
        <div class="stg-batch-top"><strong>${escapeHtml(kindLabel[batch.source?.kind] || batch.source?.kind || '导入')}</strong><span class="tag">${escapeHtml(batch.id)}</span></div>
        <p class="stg-batch-source">${escapeHtml(batch.source?.name || '未命名来源')}</p>
        <div class="stg-batch-items">${batch.items.map((item) => `<button type="button" class="stg-item-chip" data-staging-open="${escapeHtml(batch.id)}" data-staging-item="${escapeHtml(item.id)}" title="${escapeHtml(item.id)}"><span>${escapeHtml(item.id)}</span><small>${escapeHtml(item.excerpt || item.title || '')}</small></button>`).join('')}</div>
        <footer class="stg-batch-foot"><span>${batch.items.length} 题 · 剩余 <b data-stg-left>${escapeHtml(stagingRemaining(batch.expiresAt))}</b></span><div><button class="btn btn--primary btn--sm" type="button" data-staging-open="${escapeHtml(batch.id)}">继续编辑</button><button class="btn btn--ghost btn--sm" type="button" data-staging-discard-batch="${escapeHtml(batch.id)}">放弃批次</button></div></footer>
      </article>`).join('')}</div>`;
  }

  function openStagingDrawer() {
    const drawer = $('#staging-drawer');
    if (!drawer) return;
    drawer.hidden = false;
    document.body.classList.add('staging-drawer-open');
    void loadStagingTrack();
  }

  function closeStagingDrawer() {
    const drawer = $('#staging-drawer');
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    document.body.classList.remove('staging-drawer-open');
  }

  async function loadStagingTrack() {
    const box = $('#staging-track');
    if (!box) return;
    try {
      const result = await apiJson(`${API_PREFIX}/staging/batches`);
      renderStagingTrack(Array.isArray(result.batches) ? result.batches : []);
    } catch { /* 接口不可用时保持现状 */ }
  }

  function bindEditModalEvents() {
    const modal = $('#edit-modal');
    $('#edit-modal-close')?.addEventListener('click', () => closeWorkbenchModal());
    $('#edit-modal-cancel')?.addEventListener('click', () => closeWorkbenchModal());
    $('#edit-modal-confirm')?.addEventListener('click', () => { void editModalConfirm(); });
    $('#edit-modal-discard')?.addEventListener('click', () => { void editModalDiscard(); });
    $('#edit-dup-banner')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-edit-dup-action]');
      if (!button) return;
      if (button.dataset.editDupAction === 'overwrite') { void editModalConfirm(); return; }
      if (button.dataset.editDupAction === 'skip') { void editModalDiscard({ confirm: false, skipLabel: '已跳过重复题' }); }
    });
    // 重复题编号胶囊：悬停/移动时复用题库题卡浮窗，移开即收（与 TeX 列表判重徽标同一方式）。
    const dupBanner = $('#edit-dup-banner');
    dupBanner?.addEventListener('mouseover', (event) => {
      const badge = event.target.closest('[data-dup-id]');
      if (!badge) return;
      if (event.relatedTarget && badge.contains(event.relatedTarget)) return;
      showTrayPreview(badge.dataset.dupId, event);
    });
    dupBanner?.addEventListener('mousemove', (event) => {
      if (event.target.closest('[data-dup-id]')) placeTrayPreview(event);
    });
    dupBanner?.addEventListener('mouseout', (event) => {
      const badge = event.target.closest('[data-dup-id]');
      if (!badge) return;
      const next = event.relatedTarget;
      if (next && (badge.contains(next) || next.closest?.('[data-dup-id]'))) return;
      hideTrayPreview();
    });
    dupBanner?.addEventListener('mouseleave', hideTrayPreview);
    $('#edit-modal-delete-current')?.addEventListener('click', () => {
      if (workbenchState.adapter === 'staging' || !workbenchState.selectedId) return;
      void deleteWorkbenchItems([workbenchState.selectedId]);
    });
    $('#edit-modal-batch-delete')?.addEventListener('click', () => {
      if (workbenchState.adapter === 'staging' || workbenchBatch.size === 0) return;
      void deleteWorkbenchItems([...workbenchBatch]);
    });
    $('#edit-modal-prev')?.addEventListener('click', () => editModalStep(-1));
    $('#edit-modal-next')?.addEventListener('click', () => editModalStep(1));
    modal?.addEventListener('cancel', (event) => { event.preventDefault(); closeWorkbenchModal(); });
    // 仅当按下与抬起都落在遮罩空白处才视为点击遮罩关闭：
    // 文本框内拖拽选择文本时鼠标拖出编辑框，click 的 target 会冒泡成 dialog，不能误关。
    let editModalMaskPointerDown = false;
    modal?.addEventListener('pointerdown', (event) => { editModalMaskPointerDown = event.target === modal; });
    modal?.addEventListener('pointercancel', () => { editModalMaskPointerDown = false; });
    modal?.addEventListener('click', (event) => {
      const onMask = event.target === modal && editModalMaskPointerDown;
      editModalMaskPointerDown = false;
      if (onMask) closeWorkbenchModal();
    });
    $('#bank-batch-edit')?.addEventListener('click', () => { void openBankEditModal([...state.cart]); });
    $('#bank-solve-batch')?.addEventListener('click', () => { void solveBatchOpenForBank(); });
    $('#staging-drawer-open')?.addEventListener('click', openStagingDrawer);
    $('#staging-drawer-close')?.addEventListener('click', closeStagingDrawer);
    $('#stg-track-refresh')?.addEventListener('click', () => { void loadStagingTrack(); });
    $('#staging-drawer')?.addEventListener('click', (event) => {
      if (event.target === $('#staging-drawer')) closeStagingDrawer();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('#staging-drawer')?.hidden) closeStagingDrawer();
    });
    const track = $('#staging-track');
    track?.addEventListener('click', async (event) => {
      const discard = event.target.closest('[data-staging-discard-batch]');
      if (discard) {
        const batchId = discard.dataset.stagingDiscardBatch;
        if (!window.confirm(`放弃暂存批次 ${batchId}？批次内未确认的暂存题会全部清除。`)) return;
        try {
          const result = await apiJson(`${API_PREFIX}/staging/batches?id=${encodeURIComponent(batchId)}`, { method: 'DELETE' });
          if (result.ok !== true) throw new Error(result.message || result.error || '放弃失败');
          showToast(`已放弃暂存批次 · ${batchId}`);
          void loadStagingTrack();
        } catch (error) { showToast(`放弃失败：${error?.message ?? error}`); }
        return;
      }
      const open = event.target.closest('[data-staging-open]');
      if (open) {
        closeStagingDrawer();
        void openStagingBatch(open.dataset.stagingOpen, open.dataset.stagingItem || '');
      }
    });
  }

  function workbenchTexStatus(text, kind = '') {
    const node = $('#wb-tex-status');
    if (node) { node.textContent = text; node.dataset.state = kind; }
  }

  function workbenchRenderKatex() {
    const node = $('#wb-katex-preview');
    const item = workbenchState.item;
    if (!node || !item) return;
    const tex = String(workbenchState.source.tex ?? '');
    if (tex.trim() === '') { node.innerHTML = '<p class="fineprint">源码为空</p>'; return; }
    node.dataset.metaEditable = '1';
    node.dataset.metaId = item.id;
    try {
      // 预览的答案显隐只跟随编辑框底部的「显示答案」；不沿用题库页/试卷页单卡点的答案覆盖。
      node.innerHTML = renderQuestionBody(item, tex, true, { texts: {}, answerOverrides: new Map(), showAnswers: state.showAnswers });
    } catch (error) { node.innerHTML = `<p class="workbench-preview-error">${escapeHtml(String(error?.message ?? error))}</p>`; }
  }

  function workbenchRenderTexPreview() {
    const node = $('#wb-xelatex-preview');
    const status = $('#wb-xelatex-status');
    if (!node) return;
    const preview = workbenchState.source.preview;
    if (!preview) return;
    if (preview.ok === true && preview.pngUrl) {
      node.innerHTML = `<img src="${escapeHtml(preview.pngUrl)}" alt="XeLaTeX 预览">`;
      if (status) status.textContent = `编译成功 · ${Number(preview.compileMs) || 0} ms`;
      return;
    }
    const errors = Array.isArray(preview.errors) ? preview.errors : [];
    node.innerHTML = [
      `<div class="workbench-preview-error">${escapeHtml(preview.message || '编译未通过')}</div>`,
      ...errors.map((error) => `<div class="workbench-preview-error"><button type="button" data-wb-preview-line="${Number(error.line) || ''}">${error.line ? `第 ${error.line} 行` : '—'}</button>${escapeHtml(error.message ?? '')}</div>`),
      preview.logTail ? `<details><summary class="fineprint">编译日志</summary><pre class="workbench-preview-log">${escapeHtml(preview.logTail)}</pre></details>` : ''
    ].join('');
    if (status) status.textContent = `编译失败 · ${errors.length} 个错误`;
  }

  async function workbenchRunPreview() {
    const source = workbenchState.source;
    const item = workbenchState.item;
    if (!item || source.tex.trim() === '') return;
    const seq = ++source.seq;
    const status = $('#wb-xelatex-status'); if (status) status.textContent = '编译中…';
    try {
      const result = workbenchState.adapter === 'staging'
        ? await apiJson(`${API_PREFIX}/staging/item/preview`, { method: 'POST', body: { id: item.id, tex: source.tex, title: item.title || item.id } })
        : await apiJson(`${API_V2}/workbench/items/${encodeURIComponent(item.id)}/preview`, { method: 'POST', body: { tex: source.tex, title: item.title || item.id } });
      if (seq !== source.seq) return;
      source.preview = result;
      workbenchRenderTexPreview();
    } catch (error) {
      if (seq !== source.seq) return;
      source.preview = { ok: false, message: String(error?.message ?? error), errors: [] };
      workbenchRenderTexPreview();
    }
  }

  function workbenchSchedulePreview() {
    const source = workbenchState.source;
    window.clearTimeout(source.timer);
    if (!source.auto) return;
    source.timer = window.setTimeout(() => { void workbenchRunPreview(); }, 800);
  }

  async function loadWorkbenchSource() {
    const item = workbenchState.item;
    const textarea = $('#wb-tex');
    if (!item || !textarea) return;
    const source = workbenchState.source = emptyWorkbenchSource();
    textarea.value = '';
    textarea.disabled = true;
    workbenchTexStatus('正在读取…');
    const xelatexPreview = $('#wb-xelatex-preview');
    if (xelatexPreview) xelatexPreview.innerHTML = '';
    const autoPreview = $('#wb-auto-preview'); if (autoPreview) autoPreview.checked = false;
    try {
      let result;
      if (workbenchState.adapter === 'staging') {
        const fetched = await apiJson(`${API_PREFIX}/staging/item?id=${encodeURIComponent(item.id)}`);
        if (fetched.ok !== true || !fetched.item) throw new Error(fetched.message || fetched.error || '读取暂存题失败');
        result = {
          ok: true,
          tex: fetched.item.tex,
          hash: fetched.item.hash,
          answer: fetched.item.meta?.answer ?? '',
          analysis: fetched.item.meta?.analysis ?? ''
        };
      } else {
        result = await apiJson(`${API_V2}/workbench/items/${encodeURIComponent(item.id)}/source`);
        if (result.ok !== true) throw new Error(result.error || result.message || '读取源码失败');
      }
      source.tex = String(result.tex ?? '');
      source.saved = source.tex;
      source.hash = String(result.hash ?? '');
      textarea.value = source.tex;
      textarea.disabled = false;
      textarea.scrollTop = 0;
      let prefilled = false;
      if (!String(item.answer ?? '').trim() && result.answer) {
        item.answer = String(result.answer);
        const answer = $('#wb-answer'); if (answer) answer.value = item.answer;
        prefilled = true;
      }
      if (!String(item.analysis ?? '').trim() && result.analysis) {
        item.analysis = String(result.analysis);
        const analysis = $('#wb-analysis'); if (analysis) analysis.value = item.analysis;
        prefilled = true;
      }
      if (prefilled) workbenchSetDirty(true);
      workbenchRenderKatex();
      workbenchTexStatus('未修改');
      if (xelatexPreview) xelatexPreview.innerHTML = '';
    } catch (error) {
      textarea.disabled = false;
      workbenchTexStatus(`读取失败：${error?.message ?? error}`, 'bad');
      const preview = $('#wb-katex-preview');
      if (preview) preview.innerHTML = `<p class="workbench-preview-error">${escapeHtml(String(error?.message ?? error))}</p>`;
    }
  }

  function workbenchTexInput() {
    const source = workbenchState.source;
    const textarea = $('#wb-tex');
    if (!textarea) return;
    source.tex = textarea.value;
    source.dirty = source.tex !== source.saved;
    const save = $('#wb-tex-save'); if (save) save.disabled = !source.dirty;
    workbenchTexStatus(source.dirty ? '有未保存修改' : '未修改');
    updateEditBar();
    workbenchRenderKatex();
    workbenchSchedulePreview();
  }

  async function saveWorkbenchTex() {
    const item = workbenchState.item;
    const source = workbenchState.source;
    const button = $('#wb-tex-save');
    const textarea = $('#wb-tex');
    if (!item || !source.dirty || !button) return { specFixed: 0, specWarnings: [] };
    button.disabled = true; workbenchTexStatus('保存中…');
    const staging = workbenchState.adapter === 'staging';
    try {
      const result = staging
        ? await apiJson(`${API_PREFIX}/staging/item`, { method: 'POST', body: { id: item.id, tex: source.tex, baseHash: source.hash } })
        : await apiJson(`${API_V2}/workbench/items/${encodeURIComponent(item.id)}/tex`, { method: 'POST', body: { tex: source.tex, baseHash: source.hash } });
      if (result.ok !== true) {
        // q.tex 已写盘但派生元数据同步失败：同步本地基准，保留可重试状态（避免旧 baseHash 触发 409）
        if (result.code === 'derived-refresh-failed' && result.data && typeof result.data.hash === 'string') {
          const saved = typeof result.data.tex === 'string' ? result.data.tex : source.tex;
          source.tex = saved; source.saved = saved; source.hash = result.data.hash; source.dirty = true;
          if (textarea) textarea.value = saved;
        }
        throw new Error(result.error || result.message || '保存失败');
      }
      source.tex = String(result.tex ?? source.tex);
      source.saved = source.tex;
      source.hash = String(result.hash ?? source.hash);
      source.dirty = false;
      if (!staging) state.bank.texts[item.id] = source.tex;
      const listed = workbenchState.items.find((entry) => entry.id === item.id);
      for (const target of [item, listed]) {
        if (!target) continue;
        if (Array.isArray(result.figs)) target.figs = result.figs;
        if (Array.isArray(result.assets)) target.assets = result.assets;
        if (staging) target._tex = source.tex;
      }
      /**
       * 只同步「用户没有改过」的答案/解析输入框：如果用户正在编辑对应字段，
       * 保留其未保存内容，不拿源码抽取结果覆盖。
       */
      for (const [key, inputId] of [['answer', 'wb-answer'], ['analysis', 'wb-analysis']]) {
        const next = typeof result[key] === 'string' ? result[key] : '';
        if (next.trim() === '') continue;
        const input = $(`#${inputId}`);
        const original = String(workbenchState.original?.[key] ?? '');
        if (!input || input.value !== original) continue;
        input.value = next;
        item[key] = next;
        if (listed) listed[key] = next;
        if (workbenchState.original) workbenchState.original[key] = next;
      }
      if (textarea) textarea.value = source.tex;
      button.disabled = true;
      workbenchTexStatus((result.formatted === true ? '已保存并整理格式' : '已保存') + specNoticeSuffix(result));
      workbenchRenderKatex();
      const card = $('#workbench-selected-card');
      if (card) card.innerHTML = `<div class="workbench-current-head"><span class="q-card-id">${escapeHtml(item.id)}</span>${renderQuestionTypeChip(item)}</div>${renderQuestionMeta(item)}`;
      renderWorkbenchList();
      updateEditBar();
      refreshBankCardsIfVisible();
      if (!staging) {
        if (workbenchState.reviewCard && (item.review ?? '') !== '已复核') {
          try {
            const mark = await apiJson(`${API_PREFIX}/items/update`, { method: 'POST', body: { ids: [item.id], patch: { review: '已复核' } } });
            if (mark.ok === true) {
              item.review = '已复核';
              if (listed) listed.review = '已复核';
              const bankItem = state.bank.items.find((entry) => entry.id === item.id);
              if (bankItem) bankItem.review = '已复核';
              const hidden = $('#wb-review');
              if (hidden) hidden.value = '已复核';
              syncWorkbenchChips();
            } else {
              showToast('源码已保存，但复核状态写入失败');
            }
          } catch (error) {
            showToast(`源码已保存，但复核状态写入失败：${error?.message ?? error}`);
          }
        }
        window.dispatchEvent(new CustomEvent('pb3:item-saved', { detail: { id: item.id, review: item.review ?? '' } }));
      }
      showToast((result.formatted === true ? '题目源码已保存并整理格式' : '题目源码已保存') + specNoticeSuffix(result));
      return { specFixed: Number(result.specFixed) || 0, specWarnings: Array.isArray(result.specWarnings) ? result.specWarnings : [] };
    } catch (error) {
      button.disabled = !source.dirty;
      workbenchTexStatus(`保存失败：${error?.message ?? error}`, 'bad');
      updateEditBar();
      showToast(`保存失败：${error?.message ?? error}`);
      return { specFixed: 0, specWarnings: [] };
    }
  }

  function focusWorkbenchTexLine(line) {
    const textarea = $('#wb-tex');
    if (!textarea || !Number.isFinite(Number(line)) || Number(line) < 1) return;
    switchWorkbenchTab('tex');
    const lines = textarea.value.split('\n');
    let start = 0;
    for (let index = 0; index < Number(line) - 1 && index < lines.length; index += 1) start += lines[index].length + 1;
    textarea.focus();
    try { textarea.setSelectionRange(start, start + (lines[Number(line) - 1]?.length ?? 0)); } catch { /* ignore */ }
  }

  function updateWorkbenchSolveButton() {
    const button = $('#wb-solve');
    const provider = $('#wb-provider');
    const solve = workbenchState.solve;
    if (!button) return;
    const ready = Boolean(workbenchState.selectedId && provider?.value && !solve.busy);
    button.disabled = !ready;
    button.textContent = solve.busy ? '求解中…' : '模型求解';
    const cancel = $('#wb-solve-cancel'); if (cancel) cancel.hidden = !solve.busy;
    const status = $('#wb-solve-status');
    if (status && solve.status === 'idle' && !solve.busy) status.textContent = provider?.value ? '未开始' : '先配置外部模型';
  }

  async function loadWorkbenchProviders() {
    const select = $('#wb-provider');
    if (!select) return;
    try {
      const result = await apiJson(`${API_V2}/external`);
      const providers = Array.isArray(result.providers) ? result.providers.filter((item) => item.enabled !== false) : [];
      if (providers.length === 0) { select.innerHTML = '<option value="">没有可用的外部模型</option>'; updateWorkbenchSolveButton(); return; }
      const current = select.value;
      select.innerHTML = providers.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name || item.id)} · ${escapeHtml(item.model || '')}</option>`).join('');
      if (providers.some((item) => item.id === current)) select.value = current;
      updateWorkbenchSolveButton();
    } catch {
      select.innerHTML = '<option value="">模型配置读取失败</option>';
      updateWorkbenchSolveButton();
    }
  }

  function workbenchSolveReset() {
    window.clearTimeout(workbenchState.solve.timer);
    workbenchState.solve = { taskId: '', status: 'idle', result: null, error: '', timer: 0, busy: false, startedAt: 0 };
    const box = $('#wb-solve-result'); if (box) { box.hidden = true; box.innerHTML = ''; }
    const status = $('#wb-solve-status'); if (status) status.textContent = '未开始';
    updateWorkbenchSolveButton();
  }

  function workbenchSolveElapsed() {
    const started = Number(workbenchState.solve.startedAt) || 0;
    if (!started) return '00:00';
    const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function workbenchSolveStatus(text) {
    const status = $('#wb-solve-status'); if (status) status.textContent = text;
  }

  function renderWorkbenchSolve() {
    const solve = workbenchState.solve;
    const box = $('#wb-solve-result');
    if (!box) return;
    if (solve.error) {
      box.hidden = false;
      box.innerHTML = `<div class="workbench-solve-error">${escapeHtml(solve.error)}</div>`;
      return;
    }
    if (!solve.result) { box.hidden = true; box.innerHTML = ''; return; }
    const item = workbenchState.item;
    if (!item) return;
    const answer = String(solve.result.answer ?? '');
    const analysis = String(solve.result.analysis ?? '');
    const warn = String(solve.result.warn ?? '');
    box.hidden = false;
    box.innerHTML = `<div class="workbench-solve-head"><strong>求解结果 · AI 生成</strong><span>${escapeHtml(solve.status === 'done' ? '待应用' : solve.status)}</span></div>
      <div class="workbench-solve-question">${renderQuestionBody(item)}</div>
      <div class="workbench-solve-section"><h4>答案</h4><div class="q-card-body">${renderMarkdownBlocks(answer)}</div></div>
      <div class="workbench-solve-section"><h4>解析</h4><div class="q-card-body">${renderMarkdownBlocks(analysis)}</div></div>
      ${warn ? `<div class="workbench-solve-warn">${escapeHtml(warn)}</div>` : ''}
      <div class="workbench-solve-actions"><button class="btn btn--primary btn--sm" type="button" data-wb-solve-apply>应用并保存</button><button class="btn btn--ghost btn--sm" type="button" data-wb-solve-preview>查看完整解析</button></div>`;
  }

  /** 工作台求解完成/失败/取消后同步编辑框内状态；仅在仍选中同一题时刷新界面。 */
  function workbenchSolveSettleState(itemId, partial) {
    const currentId = workbenchState.selectedId;
    const currentTaskId = workbenchState.solve.taskId;
    if (currentId === itemId) {
      workbenchState.solve = { ...workbenchState.solve, ...partial };
      updateWorkbenchSolveButton();
      renderWorkbenchSolve();
    } else if (partial.taskId && currentTaskId === partial.taskId) {
      workbenchState.solve = { ...workbenchState.solve, ...partial };
    }
  }

  async function workbenchSolveStart() {
    if (!workbenchState.item || workbenchState.solve.busy) return;
    const itemId = workbenchState.selectedId;
    const providerId = $('#wb-provider')?.value ?? '';
    if (!providerId) { showToast('请先配置外部模型'); return; }
    const existing = JOB?.findActive('solve', (task) => task.context?.bankId === itemId);
    if (existing) { JOB.openTaskKey(existing.key); return; }
    workbenchState.solve = { taskId: '', status: 'queued', result: null, error: '', timer: 0, busy: true, startedAt: Date.now() };
    updateWorkbenchSolveButton(); workbenchSolveStatus('正在创建求解任务…');
    const handle = JOB.begin({
      source: 'solve',
      title: `模型求解 · ${itemId}`,
      kind: 'AI 求解',
      context: { bankId: itemId, name: itemId },
      autoClose: autoCloseWorkbenchSolve,
      onProgress(job) {
        const percent = Number(job?.percent ?? job?.progress?.percent ?? 0) || 0;
        const stage = job?.stage || (typeof job?.progress === 'object' ? job?.progress?.stage : '') || '求解中';
        if (job?.id) workbenchState.solve.taskId = job.id;
        workbenchState.solve.status = job?.status || 'running';
        if (workbenchState.selectedId === itemId) {
          workbenchSolveStatus(`求解中 · 已耗时 ${workbenchSolveElapsed()} · ${stage}${percent ? ` · ${Math.round(percent)}%` : ''}`);
          updateWorkbenchSolveButton();
        }
      },
      onDone(job) {
        workbenchSolveSettleState(itemId, { busy: false, status: 'done', result: job?.result ?? null, error: '', taskId: job?.id || workbenchState.solve.taskId });
      },
      onFail(job, task) {
        workbenchSolveSettleState(itemId, { busy: false, status: 'failed', error: task?.error || job?.error || '求解失败' });
      },
      onCancelled(job) {
        workbenchSolveSettleState(itemId, { busy: false, status: 'cancelled', error: '已取消', taskId: job?.id || workbenchState.solve.taskId });
      },
      viewResult(task) { void workbenchViewSolveResult(task); }
    });
    try {
      const result = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: { type: 'solve', kind: 'solve', itemId, providerId } });
      if (result.ok !== true) throw new Error(result.error || '创建任务失败');
      workbenchState.solve.taskId = result.job.id;
      workbenchState.solve.status = result.job.status;
      workbenchSolveStatus('模型求解中…');
      handle.attach(result.job);
    } catch (error) {
      handle.fail(error);
      workbenchSolveSettleState(itemId, { busy: false, status: 'failed', error: String(error?.message ?? error) });
      workbenchSolveStatus(`求解失败：${error?.message ?? error}`);
    }
  }

  /** 求解结果已就地渲染到当前编辑框（框未关且仍选中该题）时才自动收起进度弹窗，否则保留卡片供「查看结果」。 */
  function autoCloseWorkbenchSolve(task) {
    const itemId = task?.context?.bankId || task?.job?.itemId || '';
    if (!itemId || !task?.job?.result) return false;
    const modal = document.getElementById('edit-modal');
    if (!modal || modal.hidden) return false;
    const open = Boolean(modal.open) || (modal.hasAttribute('open') && !modal.hidden);
    return open && workbenchState.selectedId === itemId;
  }

  /** 历史/恢复任务点「查看结果」：打开该题编辑框并回填求解结果。 */
  async function workbenchViewSolveResult(task) {
    const itemId = task?.context?.bankId || task?.job?.itemId || task?.job?.payload?.itemId || '';
    if (!itemId) { showToast('找不到原题目，无法打开结果'); return; }
    const result = task?.job?.result ?? null;
    await openBankEditModal([itemId], itemId);
    if (workbenchState.selectedId !== itemId) return;
    if (result) {
      workbenchSolveSettleState(itemId, { busy: false, status: 'done', result, error: '', taskId: task.id || workbenchState.solve.taskId });
    } else if (task.status === 'done') {
      showToast('求解结果已过期或不包含内容');
    }
  }

  async function workbenchSolveCancel() {
    const id = workbenchState.solve.taskId;
    const task = (id && JOB?.findByJobId(id))
      || JOB?.findActive('solve', (entry) => entry.context?.bankId === workbenchState.selectedId)
      || null;
    if (!task) {
      if (!id) return;
      try { await apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}/actions/cancel`, { method: 'POST' }); } catch { /* ignore */ }
      workbenchState.solve.busy = false; workbenchState.solve.status = 'cancelled'; workbenchState.solve.error = '已取消';
      updateWorkbenchSolveButton(); renderWorkbenchSolve();
      return;
    }
    await JOB.cancelTask(task);
    if (task.cancelError) showToast(`取消失败：${task.cancelError}`);
  }

  async function workbenchSolveApply() {
    if (!workbenchState.item || !workbenchState.solve.result) return;
    const id = workbenchState.selectedId;
    const button = document.querySelector('[data-wb-solve-apply]'); if (button) { button.disabled = true; button.textContent = '应用中…'; }
    try {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(workbenchState.solve.taskId)}/actions/apply-solve`, { method: 'POST', body: { result: workbenchState.solve.result } });
      if (result.ok !== true) throw new Error(result.error || '应用失败');
      const applied = result.result ?? workbenchState.solve.result;
      workbenchState.item = { ...workbenchState.item, answer: applied.answer ?? '', analysis: applied.analysis ?? '', answerSource: 'ai' };
      workbenchState.original = { answer: applied.answer ?? '', analysis: applied.analysis ?? '', answerSource: 'ai' };
      workbenchState.dirty = false;
      delete state.bank.texts[id];
      await ensureItemText(id);
      const listed = workbenchState.items.find((entry) => entry.id === id); if (listed) Object.assign(listed, { answer: applied.answer, analysis: applied.analysis, answerSource: 'ai' });
      const banked = state.bank.items.find((entry) => entry.id === id); if (banked) Object.assign(banked, { answer: applied.answer, analysis: applied.analysis, answerSource: 'ai' });
      workbenchSolveReset();
      // 后端 apply-solve 已用 apply.py 把答案/解析回填到 q.tex；重新读源码，避免编辑器仍显示旧题文。
      if (workbenchState.selectedId === id) await loadWorkbenchSource();
      renderWorkbenchSelected();
      workbenchRenderKatex();
      renderWorkbenchList();
      refreshBankCardsIfVisible();
      showToast(`已应用求解结果${result.backup ? ' · 已备份' : ''}`);
    } catch (error) {
      showToast(`应用失败：${error?.message ?? error}`);
      if (button) { button.disabled = false; button.textContent = '应用并保存'; }
    }
  }

  async function loadWorkbenchSolveHistory() {
    const box = $('#wb-solve-history');
    if (!box) return;
    if (!box.hidden) { box.hidden = true; box.innerHTML = ''; return; }
    try {
      const result = await apiJson(`${API_V2}/jobs?type=solve&limit=20`);
      const jobs = Array.isArray(result.tasks) ? result.tasks.slice(0, 20) : [];
      box.hidden = false;
      box.innerHTML = jobs.length === 0 ? '<p class="fineprint">暂无求解历史</p>' : jobs.map((job) => `<button type="button" class="workbench-solve-history-row" data-wb-history-id="${escapeHtml(job.id)}"><span>${escapeHtml(job.itemId || '')}</span><em>${escapeHtml(job.status || '')}${job.stage ? ` · ${escapeHtml(job.stage)}` : ''}</em><small>${escapeHtml(job.updatedAt || '')}</small></button>`).join('');
    } catch (error) {
      box.hidden = false; box.innerHTML = `<p class="workbench-solve-error">${escapeHtml(String(error?.message ?? error))}</p>`;
    }
  }

  function workbenchSolvePreviewHtml() {
    const item = workbenchState.item; const result = workbenchState.solve.result;
    if (!item || !result) return '';
    return `<div class="workbench-solve-preview-head"><span class="q-card-id">${escapeHtml(item.id)}</span><span>题目 / 答案 / 解析</span></div><div class="workbench-solve-preview-body"><div class="q-card-body">${renderQuestionBody(item)}</div><div class="workbench-solve-section"><h4>答案</h4><div class="q-card-body">${renderMarkdownBlocks(String(result.answer ?? ''))}</div></div><div class="workbench-solve-section"><h4>解析</h4><div class="q-card-body">${renderMarkdownBlocks(String(result.analysis ?? ''))}</div></div></div>`;
  }

  function showWorkbenchSolvePreview(event) {
    const node = $('#workbench-solve-preview');
    if (!node) return;
    node.innerHTML = workbenchSolvePreviewHtml(); if (node.innerHTML === '') return;
    node.hidden = false;
    placeWorkbenchSolvePreview(event);
  }
  function placeWorkbenchSolvePreview(event) {
    const node = $('#workbench-solve-preview'); if (!node || node.hidden) return;
    const width = node.offsetWidth; const height = node.offsetHeight;
    let left = event.clientX - width - 18; if (left < 12) left = event.clientX + 18;
    left = Math.min(Math.max(12, left), Math.max(12, window.innerWidth - width - 12));
    let top = event.clientY - 80;
    top = Math.min(Math.max(12, top), Math.max(12, window.innerHeight - Math.min(height, window.innerHeight - 24) - 12));
    node.style.left = `${Math.round(left)}px`; node.style.top = `${Math.round(top)}px`;
  }
  function hideWorkbenchSolvePreview() { const node = $('#workbench-solve-preview'); if (node) node.hidden = true; }

  async function saveWorkbench(options = {}) {
    if (!workbenchState.selectedId) return;
    const id = workbenchState.selectedId;
    const staging = workbenchState.adapter === 'staging';
    const button = $('#wb-save');
    if (button) { button.disabled = true; button.textContent = '保存中…'; }
    try {
      const patch = workbenchPatch();
      // 从首页「题目核对」卡片进入：保存即视为核对完成，统一把复核状态更新为「已复核」。
      if (workbenchState.reviewCard) patch.review = '已复核';
      const original = workbenchState.original ?? {};
      const changedAnswer = patch.answer !== (original.answer ?? '') || patch.analysis !== (original.analysis ?? '');
      let item;
      if (staging) {
        const result = await apiJson(`${API_PREFIX}/staging/item`, {
          method: 'POST',
          body: { id, meta: patch, title: workbenchState.item?.title || '' }
        });
        if (result.ok !== true) throw new Error(result.message || result.error || '保存失败');
        const meta = result.item?.meta && typeof result.item.meta === 'object' ? result.item.meta : patch;
        item = { ...(workbenchState.item ?? {}), ...meta, id, title: result.item?.title || workbenchState.item?.title || '' };
        const listed = workbenchState.items.find((entry) => entry.id === id);
        if (listed) Object.assign(listed, meta);
      } else {
        patch.answerSource = changedAnswer ? 'human' : (workbenchState.item?.answerSource ?? original.answerSource ?? '');
        const result = await apiJson(`${API_PREFIX}/items/update`, { method: 'POST', body: { ids: [id], patch } });
        if (result.ok !== true) throw new Error(result.message || result.error || '保存失败');
        item = { ...(workbenchState.item ?? {}), ...patch };
        const listed = workbenchState.items.find((entry) => entry.id === id); if (listed) Object.assign(listed, patch);
        const bankItem = state.bank.items.find((entry) => entry.id === id); if (bankItem) Object.assign(bankItem, patch);
      }
      workbenchState.item = item;
      workbenchState.dirty = false;
      workbenchState.original = { answer: item.answer ?? '', analysis: item.analysis ?? '', answerSource: item.answerSource ?? '' };
      renderWorkbenchList(); renderWorkbenchSelected(); updateEditModalChrome();
      workbenchRenderKatex();
      refreshBankCardsIfVisible();
      if (!staging) window.dispatchEvent(new CustomEvent('pb3:item-saved', { detail: { id, review: item.review ?? '' } }));
      if (!options.silentToast) showToast(staging ? `已保存暂存题修改 · ${id}` : `已保存元数据 · ${id}`);
    } catch (error) { showToast(`保存失败：${error?.message ?? error}`); }
    finally { if (button) { button.textContent = '保存'; button.disabled = !workbenchState.dirty; } }
  }

  /**
   * 题卡渲染。ctx 可选（精品卷详情页传自己的 texts/cart/答案状态）：
   *   ctx = { texts, cart, answerOverrides, showAnswers }
   * options.readonly=true：只读展示（考试阅卷页复用精品卷题卡渲染），不出勾选框/编辑/试题栏按钮。
   * 不传 ctx/options 时行为与改造前逐字一致。
   */
  function renderQuestionCard(item, ctx = null, options = {}) {
    const readonly = options?.readonly === true;
    const cart = ctx ? ctx.cart : state.cart;
    const cartSelected = readonly ? false : (cart?.has(item.id) ?? false);
    const metaActive = readonly ? false : (ctx ? false : metaBatch.active);
    const selected = readonly ? false : (metaActive ? metaBatch.selected.has(item.id) : cartSelected);
    const order = !readonly && !metaActive && cartSelected ? [...cart].indexOf(item.id) + 1 : 0;
    const inCart = order > 0;
    const checkLabel = metaActive ? '选择元数据' : (inCart ? '从试题栏移出' : '加入试题栏');
    const checkHtml = readonly ? '' : `
        <label class="q-check" aria-label="${checkLabel} ${escapeHtml(item.id)}" title="${inCart ? '已在试题栏，点击移出' : (metaActive ? '选择元数据' : '加入试题栏')}">
          <input type="checkbox" data-select="${escapeHtml(item.id)}"${selected ? ' checked' : ''}>
          <span class="box"></span>
          <span class="q-card-order${inCart ? '' : ' is-empty'}"${inCart ? ` title="在试题栏里排第 ${order} 位"` : ' aria-hidden="true"'}>${inCart ? order : ''}</span>
        </label>`;
    const actionsHtml = readonly ? '' : `
            <span class="q-card-actions">
              <button class="q-edit q-edit-open" type="button" data-edit-open="${escapeHtml(item.id)}" title="打开编辑框编辑这道题">${ICON('pen')}编辑</button>
              <button class="q-edit q-fav${window.PB4Favs && window.PB4Favs.has(item.id) ? ' is-active' : ''}" type="button" data-fav-toggle="${escapeHtml(item.id)}" aria-pressed="${window.PB4Favs && window.PB4Favs.has(item.id) ? 'true' : 'false'}" title="收藏这道题（收藏后可在左下角菜单 → 我的收藏 查看）">${window.PB4Favs && window.PB4Favs.has(item.id) ? '★ 已收藏' : '☆ 收藏'}</button>
              <button class="q-edit q-correct-open" type="button" data-correct-open="${escapeHtml(item.id)}" title="对这道题提交纠错">${ICON('tag')}纠错</button>
              <button class="q-edit q-cart" type="button" data-cart-toggle="${escapeHtml(item.id)}" aria-pressed="${cartSelected}" title="${cartSelected ? '从试题栏移除' : '加入试题栏'}">${ICON('layers')}${cartSelected ? '移出试题栏' : '加入试题栏'}</button>
            </span>`;
    return `
      <article class="q-card${readonly ? ' q-card--readonly' : ''}${selected ? ' is-selected' : ''}${inCart ? ' is-in-cart' : ''}" data-id="${escapeHtml(item.id)}"${readonly ? '' : ' data-meta-editable="1"'}>${checkHtml}
        <div class="q-card-main">
          <div class="q-card-head">
            <span class="q-card-id">${escapeHtml(item.id)}</span>
            ${renderQuestionTypeChip(item)}${actionsHtml}
          </div>
          ${renderQuestionMeta(item, ctx)}
          ${renderQuestionBody(item, null, false, ctx)}
          ${item.source ? `<div class="q-card-source">来源：${escapeHtml(item.source)}</div>` : ''}
        </div>
      </article>`;
  }

  const editModalState = { adapter: 'bank', trigger: null };
  const metaBatch = { active: false, selected: new Set(), busy: false, catalog: null };
  const workbenchBatch = new Set();
  const trashState = { items: [], selected: new Set(), loading: false, error: null, requestId: 0 };
  const workbenchState = { items: [], facets: null, total: 0, page: readSavedPage('workbench', 1), pages: 1, loading: false, error: null, selectedId: null, item: null, original: null, dirty: false, tab: 'meta', kpData: null, source: { tex: '', saved: '', hash: '', dirty: false, seq: 0, auto: false, timer: 0, preview: null }, solve: { taskId: '', status: 'idle', result: null, error: '', timer: 0, busy: false, startedAt: 0 }, filters: { search: '', track: '', stage: '', kind: '', review: '', answerSource: '', type: 'all' }, adapter: 'bank', batchId: '', batchSource: null, reviewCard: false };

  const metaEdit = {
    id: null,
    item: null,
    meta: null,
    state: 'idle',
    message: '',
    kpData: null,
    kpOpen: false,
    kpQuery: '',
    kpIndex: 0,
    kpHits: []
  };

  function metaOriginFieldsHtml(track, origin) {
    const fields = INTAKE_ORIGIN[track] ?? INTAKE_ORIGIN.default;
    return fields.map(([key, label]) => `<label class="field"><span>出处 · ${escapeHtml(label)}</span><input data-meta-origin="${escapeHtml(key)}" value="${escapeHtml(origin?.[key] ?? '')}"></label>`).join('');
  }

  function metaEditorHtml(item, meta) {
    const option = (value, current, label = value) => `<option value="${escapeHtml(value)}"${String(current ?? '') === String(value) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    const stageOptions = INTAKE_STAGES[meta.track] ?? [];
    const knowledge = Array.isArray(meta.knowledge) ? meta.knowledge : [];
    const catalogs = Array.isArray(meta.catalog) ? meta.catalog : [];
    return `
      <div class="meta-modal" role="dialog" aria-modal="true" aria-label="编辑元数据">
        <header class="meta-modal-head">
          <div><strong>编辑元数据 · ${escapeHtml(item.id)}</strong><p>只写 meta.yml：题目片段和配图一字不动。</p></div>
          <button class="icon-btn" type="button" data-meta-close aria-label="关闭">${ICON('x')}</button>
        </header>
        <div class="meta-modal-body">
          <div class="meta-form-grid">
            <label class="field"><span>板块 board</span><input id="meta-board" value="${escapeHtml(meta.board ?? '')}"></label>
            <label class="field"><span>题型 type</span><select id="meta-type">${['选择题','实验题','计算题','填空题'].map((value) => option(value, meta.type)).join('')}</select></label>
            <label class="field"><span>轨道 track</span><select id="meta-track">${['','高考','竞赛','强基','自编'].map((value) => option(value, meta.track, value === '' ? '未标' : value)).join('')}</select></label>
            <label class="field"><span>阶段 stage</span><select id="meta-stage">${['', ...stageOptions].map((value) => option(value, meta.stage, value === '' ? '未标' : value)).join('')}</select></label>
            <label class="field"><span>难度 difficulty</span><select id="meta-difficulty">${['', '1','2','3','4','5'].map((value) => option(value, meta.difficulty, value === '' ? '未标' : `${value} 级`)).join('')}</select></label>
            <label class="field"><span>种类 kind</span><select id="meta-kind">${['','理论','实验'].map((value) => option(value, meta.kind, value === '' ? '未标' : value)).join('')}</select></label>
            <label class="field"><span>复核 review</span><select id="meta-review">${['','未复核','已复核','待订正'].map((value) => option(value, meta.review, value === '' ? '未标' : value)).join('')}</select></label>
            <label class="field"><span>复核备注</span><input id="meta-review-note" value="${escapeHtml(meta.reviewNote ?? '')}" placeholder="如：答案待核"></label>
            <label class="field"><span>来源 source</span><input id="meta-source" value="${escapeHtml(meta.source ?? '')}" placeholder="如：周周测 01周直线运动2"></label>
            <label class="field"><span>标签 tags</span><input id="meta-tags" value="${escapeHtml((meta.tags ?? []).join('，'))}" placeholder="用逗号分隔"></label>
            <label class="field"><span>答案 answer</span><input id="meta-answer" value="${escapeHtml(meta.answer ?? '')}" placeholder="如：AD"></label>
            <label class="field field--wide"><span>解析 analysis</span><textarea id="meta-analysis" rows="3">${escapeHtml(meta.analysis ?? '')}</textarea></label>
            <div class="meta-origin-fields" id="meta-origin-fields">${metaOriginFieldsHtml(meta.track, meta.origin)}</div>
          </div>
          <div class="meta-kp-block">
            <label class="field"><span>知识点</span><input id="meta-kp-input" value="" placeholder="输入关键词搜索知识点…" autocomplete="off"></label>
            <div class="kp-chips" id="meta-kp-chips">${knowledge.map((point, index) => `<span class="kp-chip" title="${escapeHtml((point.path ?? []).join(' / '))}">${escapeHtml(point.name ?? point.id ?? '')}<button type="button" data-meta-kp-remove="${index}" aria-label="移除">×</button></span>`).join('')}</div>
          </div>
          <div class="meta-kp-block catalog-field">
            <label class="field"><span>章节目录</span><input id="meta-catalog-input" value="" placeholder="输入关键词搜索章节…" autocomplete="off"></label>
            <div class="kp-chips" id="meta-catalog-chips">${catalogs.map((node, index) => `<span class="kp-chip" title="${escapeHtml((node.path ?? []).join(' / '))}">${escapeHtml(node.name ?? node.id ?? '')}<button type="button" data-catalog-remove="${index}" aria-label="移除章节">×</button></span>`).join('')}</div>
            <div class="kp-list" id="meta-catalog-list" hidden></div>
          </div>
          <div class="meta-modal-message">${escapeHtml(metaEdit.message ?? '')}</div>
        </div>
        <footer class="meta-modal-foot">
          <span>只保存元数据 —— 题目片段与配图不会改动。</span>
          <div>
            <button class="btn btn--ghost btn--sm" type="button" data-meta-close>取消</button>
            <button class="btn btn--primary btn--sm" type="button" id="meta-save"${metaEdit.state === 'saving' ? ' disabled' : ''}>${metaEdit.state === 'saving' ? '保存中…' : '保存元数据'}</button>
          </div>
        </footer>
      </div>`;
  }

  function metaEditRead() {
    const value = (id) => $('#' + id)?.value ?? '';
    const origin = {};
    $$('#meta-modal [data-meta-origin]').forEach((input) => {
      if (input.value.trim() !== '') origin[input.dataset.metaOrigin] = input.value.trim();
    });
    const difficulty = value('meta-difficulty');
    return {
      board: value('meta-board'),
      type: value('meta-type'),
      track: value('meta-track'),
      stage: value('meta-stage'),
      difficulty: difficulty === '' ? null : Number(difficulty),
      kind: value('meta-kind'),
      review: value('meta-review'),
      reviewNote: value('meta-review-note'),
      answer: value('meta-answer'),
      analysis: value('meta-analysis'),
      source: value('meta-source'),
      tags: value('meta-tags').split(/[，,]/).map((tag) => tag.trim()).filter(Boolean),
      origin,
      knowledge: metaEdit.meta.knowledge ?? [],
      catalog: metaEdit.meta.catalog ?? []
    };
  }

  function metaRenderKpChips() {
    const holder = $('#meta-kp-chips');
    if (!holder) return;
    const points = metaEdit.meta?.knowledge ?? [];
    holder.innerHTML = points.map((point, index) => `<span class="kp-chip" title="${escapeHtml((point.path ?? []).join(' / '))}">${escapeHtml(point.name ?? point.id ?? '')}<button type="button" data-meta-kp-remove="${index}" aria-label="移除">×</button></span>`).join('');
  }

  function metaKpPosition() {
    const list = $('#meta-kp-list');
    const input = $('#meta-kp-input');
    if (!list || !input || list.hidden) return;
    const rect = input.getBoundingClientRect();
    const available = Math.max(96, rect.top - 12);
    const height = Math.min(320, available);
    list.style.left = `${Math.round(rect.left)}px`;
    list.style.width = `${Math.round(rect.width)}px`;
    list.style.maxHeight = `${height}px`;
    const actual = Math.min(list.scrollHeight, height);
    list.style.top = `${Math.max(8, Math.round(rect.top - actual - 6))}px`;
  }

  function metaRenderKpList() {
    const list = $('#meta-kp-list');
    const input = $('#meta-kp-input');
    if (!list || !input) return;
    if (!metaEdit.kpOpen || metaEdit.kpQuery.trim() === '') { list.hidden = true; return; }
    const query = metaEdit.kpQuery.trim().toLowerCase();
    const points = metaEdit.kpData?.points ?? [];
    metaEdit.kpHits = points.filter((point) => [point.name, point.id, ...(point.path ?? [])].join(' ').toLowerCase().includes(query)).slice(0, 20);
    list.hidden = false;
    list.innerHTML = metaEdit.kpHits.length === 0
      ? '<div class="kp-option"><small>没搜到；换个关键词</small></div>'
      : metaEdit.kpHits.map((point, index) => {
        const group = String(point.root ?? point.board ?? '').replace(/复习$/, '');
        return `<button class="kp-option${index === metaEdit.kpIndex ? ' is-active' : ''}" type="button" data-meta-kp-index="${index}"><strong>${escapeHtml(point.name ?? point.id ?? '')}</strong><small>${escapeHtml([group, ...(point.path ?? [])].filter(Boolean).join(' · '))}</small></button>`;
      }).join('');
    metaKpPosition();
    requestAnimationFrame(metaKpPosition);
  }

  async function ensureMetaKpData() {
    if (metaEdit.kpData) return;
    const result = await apiJson(`${API_PREFIX}/knowledge-points`);
    if (result.ok === true) metaEdit.kpData = result;
  }

  function openMetaEditor(id) {
    const item = state.bank.items.find((entry) => entry.id === id) ?? state.cartData.get(id) ?? null;
    if (!item) { showToast('找不到这道题的元数据'); return; }
    metaEdit.id = id;
    metaEdit.item = item;
    metaEdit.state = 'idle';
    metaEdit.message = '';
    metaEdit.kpQuery = '';
    metaEdit.kpOpen = false;
    metaEdit.meta = {
      board: item.board ?? '高中物理',
      type: item.type ?? '选择题',
      track: item.track ?? '',
      stage: item.stage ?? '',
      difficulty: item.difficulty ?? null,
      kind: item.kind ?? '',
      review: item.review ?? '',
      reviewNote: item.reviewNote ?? '',
      answer: item.answer ?? '',
      analysis: item.analysis ?? '',
      source: item.source ?? '',
      origin: item.origin && typeof item.origin === 'object' ? { ...item.origin } : {},
      tags: Array.isArray(item.tags) ? item.tags : [],
      knowledge: Array.isArray(item.knowledge) ? item.knowledge.map((point) => ({ ...point })) : [],
      catalog: Array.isArray(item.catalog) ? item.catalog.map((node) => ({ ...node })) : []
    };
    const modal = $('#meta-modal');
    if (!modal) return;
    let kpList = $('#meta-kp-list');
    if (!kpList) {
      kpList = document.createElement('div');
      kpList.id = 'meta-kp-list';
      kpList.className = 'kp-list';
      kpList.hidden = true;
      document.body.append(kpList);
    }
    modal.hidden = false;
    modal.innerHTML = metaEditorHtml(item, metaEdit.meta);
    modal.classList.add('is-open');
    ensureMetaKpData();
    bindCatalogPicker('meta-catalog-input', 'meta-catalog-list', 'meta-catalog-chips', () => metaEdit.meta?.catalog ?? [], (list) => { if (metaEdit.meta) metaEdit.meta.catalog = list; });
    bindMetaEditorEvents();
  }

  function closeMetaEditor() {
    const modal = $('#meta-modal');
    if (modal) { modal.hidden = true; modal.classList.remove('is-open'); modal.innerHTML = ''; }
    const list = $('#meta-kp-list');
    if (list) list.hidden = true;
    metaEdit.id = null;
    metaEdit.item = null;
    metaEdit.meta = null;
  }

  function bindMetaEditorEvents() {
    const modal = $('#meta-modal');
    if (!modal) return;
    modal.addEventListener('click', (event) => {
      if (event.target === modal || event.target.closest('[data-meta-close]')) { closeMetaEditor(); return; }
      const remove = event.target.closest('[data-meta-kp-remove]');
      if (remove) {
        metaEdit.meta.knowledge.splice(Number(remove.dataset.metaKpRemove), 1);
        metaRenderKpChips();
        return;
      }
      const pick = event.target.closest('[data-meta-kp-index]');
      if (pick) {
        const point = metaEdit.kpHits[Number(pick.dataset.metaKpIndex)];
        if (point && !metaEdit.meta.knowledge.some((entry) => entry.library === point.library && entry.id === point.id)) {
          metaEdit.meta.knowledge.push({ library: point.library, id: point.id, name: point.name, path: point.path ?? [] });
          metaRenderKpChips();
        }
        metaEdit.kpOpen = false;
        metaRenderKpList();
      }
    });
    modal.addEventListener('change', (event) => {
      if (event.target.id === 'meta-track') {
        metaEdit.meta = metaEditRead();
        metaEdit.meta.stage = '';
        const stage = $('#meta-stage');
        const options = INTAKE_STAGES[metaEdit.meta.track] ?? [];
        if (stage) stage.innerHTML = ['<option value="">未标</option>', ...options.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join('');
        const origin = $('#meta-origin-fields');
        if (origin) origin.innerHTML = metaOriginFieldsHtml(metaEdit.meta.track, metaEdit.meta.origin);
      }
    });
    modal.addEventListener('input', (event) => {
      if (event.target.id === 'meta-kp-input') {
        metaEdit.kpQuery = event.target.value;
        metaEdit.kpIndex = 0;
        metaEdit.kpOpen = true;
        ensureMetaKpData().then(metaRenderKpList);
        return;
      }
      metaEdit.meta = metaEditRead();
    });
    $('#meta-kp-input')?.addEventListener('focus', () => {
      metaEdit.kpOpen = true;
      metaEdit.kpQuery = $('#meta-kp-input').value;
      ensureMetaKpData().then(metaRenderKpList);
    });
    $('#meta-kp-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); metaEdit.kpIndex = Math.min(metaEdit.kpIndex + 1, Math.max(0, metaEdit.kpHits.length - 1)); metaRenderKpList(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); metaEdit.kpIndex = Math.max(0, metaEdit.kpIndex - 1); metaRenderKpList(); }
      else if (event.key === 'Enter') { event.preventDefault(); const point = metaEdit.kpHits[metaEdit.kpIndex] ?? metaEdit.kpHits[0]; if (point && !metaEdit.meta.knowledge.some((entry) => entry.library === point.library && entry.id === point.id)) { metaEdit.meta.knowledge.push({ library: point.library, id: point.id, name: point.name, path: point.path ?? [] }); metaRenderKpChips(); } metaEdit.kpOpen = false; metaRenderKpList(); }
      else if (event.key === 'Escape') { metaEdit.kpOpen = false; metaRenderKpList(); }
    });
    $('#meta-save')?.addEventListener('click', saveMetaEditor);
    modal.addEventListener('scroll', () => { if (metaEdit.kpOpen) metaKpPosition(); }, { passive: true });
    $('#viewport')?.addEventListener('scroll', () => { if (metaEdit.kpOpen) metaKpPosition(); }, { passive: true });
  }

  async function saveMetaEditor() {
    if (!metaEdit.id || !metaEdit.meta) return;
    const patch = metaEditRead();
    const previous = metaEdit.item ?? {};
    const answerChanged = patch.answer !== (previous.answer ?? '') || patch.analysis !== (previous.analysis ?? '');
    patch.answerSource = answerChanged ? 'human' : (previous.answerSource ?? '');
    metaEdit.state = 'saving';
    metaEdit.message = '';
    const button = $('#meta-save');
    if (button) { button.disabled = true; button.textContent = '保存中…'; }
    const result = await apiJson(`${API_PREFIX}/items/update`, { method: 'POST', body: { ids: [metaEdit.id], patch } });
    if (result.ok !== true) {
      metaEdit.state = 'idle';
      metaEdit.message = result.message || '保存失败';
      if (button) { button.disabled = false; button.textContent = '保存元数据'; }
      const msg = $('.meta-modal-message');
      if (msg) msg.textContent = metaEdit.message;
      return;
    }
    const target = state.bank.items.find((entry) => entry.id === metaEdit.id) ?? state.cartData.get(metaEdit.id);
    if (target) Object.assign(target, patch);
    const id = metaEdit.id;
    closeMetaEditor();
    renderBank();
    syncCartUI();
    window.dispatchEvent(new CustomEvent('pb3:item-saved', { detail: { id, review: patch.review ?? '' } }));
    showToast(`已保存元数据 · ${id}（题目片段未动）`);
  }

  function isDialogOpen(node) {
    if (!node) return false;
    return node.open === true || (typeof node.showModal !== 'function' && node.hasAttribute('open'));
  }
  function openDialogNode(modal) {
    if (!modal) return;
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
    modal.hidden = false;
    if (typeof modal.showModal === 'function') { if (!modal.open) modal.showModal(); } else modal.setAttribute('open', '');
    modal.style.zIndex = '2147483647';
  }
  function closeDialogNode(modal) {
    if (!modal) return;
    if (typeof modal.close === 'function' && modal.open) modal.close();
    modal.hidden = true;
  }
  /** 按钮忙碌态：防重复点击，请求结束后恢复。 */
  async function withButtonBusy(button, task) {
    if (!button) return task();
    if (button.dataset.busy === '1') return undefined;
    button.dataset.busy = '1'; button.setAttribute('aria-busy', 'true'); button.disabled = true;
    try { return await task(); }
    finally {
      delete button.dataset.busy; button.removeAttribute('aria-busy');
      if (button.isConnected) button.disabled = false;
    }
  }

  const STORAGE_HINT_DEFAULT = '自动清理每天首次启动后 60 秒执行；快照每天首次打开 App 后台创建，最多保留 2 份。';
  const storageState = { data: null, inflight: null, queued: false, loaded: false, hintError: false };
  const storageFilesState = { path: '', entries: [], total: 0, pages: 1, page: 1, pageSize: 50, widths: { name: 'minmax(220px, 1fr)', size: '92px', date: '96px', actions: '168px' }, seq: 0, trashSeq: 0, loaded: false, trashLoaded: false, pagerSig: '', retry: null };
  try { const saved = JSON.parse(localStorage.getItem('physics-bank-v2.file-columns') || 'null'); if (saved && typeof saved === 'object') Object.assign(storageFilesState.widths, saved); } catch {}
  function storageFilesEsc(value) { return escapeHtml(String(value ?? '')); }
  function storageFilesTable() { const table = $('#storage-files-table'); if (!table) return; table.style.setProperty('--col-name', storageFilesState.widths.name); table.style.setProperty('--col-size', storageFilesState.widths.size); table.style.setProperty('--col-date', storageFilesState.widths.date); table.style.setProperty('--col-actions', storageFilesState.widths.actions); }
  function renderStorageFileHead() {
    const head = $('#storage-files-head'); if (!head) return;
    storageFilesTable();
    if (head.dataset.built === '1') return;
    head.dataset.built = '1';
    head.innerHTML = `<span>名称<i class="storage-col-resizer" data-file-resize="name"></i></span><span>大小 / 项数<i class="storage-col-resizer" data-file-resize="size"></i></span><span>修改日期<i class="storage-col-resizer" data-file-resize="date"></i></span><span>操作</span>`;
    head.querySelectorAll('[data-file-resize]').forEach((handle) => handle.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const col = handle.dataset.fileResize; const startX = event.clientX;
      const headCell = handle.parentElement; const startWidth = headCell.getBoundingClientRect().width;
      const move = (moveEvent) => { const width = Math.max(col === 'name' ? 180 : 56, Math.round(startWidth + moveEvent.clientX - startX)); storageFilesState.widths[col] = `${width}px`; storageFilesTable(); };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); try { localStorage.setItem('physics-bank-v2.file-columns', JSON.stringify(storageFilesState.widths)); } catch {} };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    }));
  }
  function renderStorageFilePager(total) {
    const pages = storageFilesState.pages;
    storageFilesState.page = Math.max(1, Math.min(pages, storageFilesState.page));
    const sig = `${total}|${pages}|${storageFilesState.page}|${storageFilesState.pageSize}`;
    if (storageFilesState.pagerSig === sig) return;
    storageFilesState.pagerSig = sig;
    const nums = [...new Set([1, pages, storageFilesState.page - 1, storageFilesState.page, storageFilesState.page + 1])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
    const buttons = nums.map((n, i) => `${i > 0 && n - nums[i - 1] > 1 ? '<span>…</span>' : ''}<button type="button" data-file-page="${n}" class="${n === storageFilesState.page ? 'is-active' : ''}">${n}</button>`).join('');
    const html = `<span>共 ${total} 项 · 第 ${storageFilesState.page}/${pages} 页</span><div class="pager-btns"><button type="button" data-file-page="${storageFilesState.page - 1}"${storageFilesState.page <= 1 ? ' disabled' : ''}>‹</button>${buttons}<button type="button" data-file-page="${storageFilesState.page + 1}"${storageFilesState.page >= pages ? ' disabled' : ''}>›</button><select data-file-page-size>${[20,50,100].map((n) => `<option value="${n}"${n === storageFilesState.pageSize ? ' selected' : ''}>${n}/页</option>`).join('')}</select></div>`;
    for (const id of ['#storage-files-pager-top', '#storage-files-pager-bottom']) { const box = $(id); if (box) box.innerHTML = html; }
  }
  function renderStorageFiles(data) {
    const list = $('#storage-files-list'); const pathBox = $('#storage-files-path');
    if (pathBox) { const parts = String(data.path || '').split('/').filter(Boolean); pathBox.innerHTML = `<button type="button" class="text-btn" data-file-path="">题库</button>${parts.map((part, index) => ` / <button type="button" class="text-btn" data-file-path="${storageFilesEsc(parts.slice(0, index + 1).join('/'))}">${storageFilesEsc(part)}</button>`).join('')}`; }
    const up = $('#storage-files-up'); if (up) up.disabled = !data.path;
    if (!list) return;
    storageFilesState.entries = data.entries ?? []; storageFilesState.total = Number(data.total) || 0; storageFilesState.pages = Number(data.pages) || 1; storageFilesState.page = Number(data.page) || 1; renderStorageFileHead();
    const total = storageFilesState.total; renderStorageFilePager(total);
    if (!total) { list.innerHTML = '<p class="fineprint" style="padding:14px">这个文件夹是空的</p>'; return; }
    list.innerHTML = storageFilesState.entries.map((entry) => `<div class="storage-file-row" data-file-entry="${storageFilesEsc(entry.name)}" data-file-type="${entry.type}">
      <div class="storage-file-name"><svg class="icon"><use href="#i-${entry.type === 'dir' ? 'folder' : 'file'}"></use></svg><strong title="${storageFilesEsc(entry.name)}">${storageFilesEsc(entry.name)}</strong>${entry.locked ? '<span class="storage-file-lock">锁定</span>' : entry.inheritedLock ? '<span class="storage-file-lock">继承锁</span>' : ''}</div>
      <span class="storage-file-size">${entry.type === 'dir' ? '目录' : formatBytes(entry.size)}</span>
      <span class="storage-file-date">${new Date(entry.modifiedAt).toLocaleDateString()}</span>
      <div class="storage-file-actions">
        ${entry.type === 'dir' ? `<button class="storage-file-action" type="button" title="进入" data-file-enter="${storageFilesEsc(entry.name)}"><svg class="icon"><use href="#i-chevron-right"></use></svg></button>` : ''}
        <button class="storage-file-action" type="button" title="${entry.type === 'dir' ? '下载 ZIP' : '下载'}" data-file-download="${storageFilesEsc(entry.name)}"><svg class="icon"><use href="#i-download"></use></svg></button>
        <button class="storage-file-action" type="button" title="重命名" data-file-rename="${storageFilesEsc(entry.name)}"${entry.type === 'dir' && entry.name === 'bank' ? ' disabled' : ''}><svg class="icon"><use href="#i-pen"></use></svg></button>
        <button class="storage-file-action" type="button" title="在系统中打开" data-file-reveal="${storageFilesEsc(entry.name)}"><svg class="icon"><use href="#i-eye"></use></svg></button>
        <button class="storage-file-action" type="button" title="${entry.locked ? '解锁' : '锁定'}" data-file-lock="${storageFilesEsc(entry.name)}"><svg class="icon"><use href="#i-lock"></use></svg></button>
        <button class="storage-file-action" type="button" title="删除" data-file-delete="${storageFilesEsc(entry.name)}"${entry.deletable ? '' : ' disabled'}><svg class="icon"><use href="#i-trash"></use></svg></button>
      </div></div>`).join('');
  }
  function storageFilesLoading() {
    const list = $('#storage-files-list'); if (!list) return;
    list.innerHTML = '<p class="fineprint" style="padding:14px">读取中…</p>';
  }
  async function refreshStorageFiles(pathValue = storageFilesState.path, page = 1) {
    const seq = ++storageFilesState.seq;
    const targetPath = pathValue || '';
    const targetPage = Math.max(1, Number(page) || 1);
    storageFilesState.retry = { path: targetPath, page: targetPage };
    const changed = targetPath !== storageFilesState.path || targetPage !== storageFilesState.page || !storageFilesState.loaded;
    if (changed) storageFilesLoading();
    try {
      const data = await apiJson(`${API_V2}/storage/files?path=${encodeURIComponent(targetPath)}&page=${targetPage}&pageSize=${storageFilesState.pageSize}`);
      if (seq !== storageFilesState.seq) return;
      if (data.ok !== true) throw new Error(data.error || data.message || '读取失败');
      storageFilesState.retry = null;
      storageFilesState.loaded = true;
      storageFilesState.path = data.path || ''; storageFilesState.page = Number(data.page) || 1; storageFilesState.total = Number(data.total) || 0; storageFilesState.pages = Number(data.pages) || 1;
      renderStorageFiles(data);
    } catch (error) {
      if (seq !== storageFilesState.seq) return;
      const list = $('#storage-files-list');
      if (list) list.innerHTML = `<p class="bank-error" style="padding:14px">读取失败：${storageFilesEsc(error?.message ?? error)} <button type="button" class="text-btn" data-file-retry="1">重试</button></p>`;
    }
  }
  async function refreshStorageTrash() {
    const seq = ++storageFilesState.trashSeq;
    try {
      const data = await apiJson(`${API_V2}/storage/files/trash`);
      if (seq !== storageFilesState.trashSeq) return;
      if (data.ok !== true) throw new Error(data.error || data.message || '读取回收站失败');
      const box = $('#storage-files-trash'); if (!box) return;
      const entries = data.entries ?? []; setText('storage-files-trash-count', String(entries.length));
      box.innerHTML = entries.length ? entries.map((entry) => `<div class="storage-trash-row"><span title="${storageFilesEsc(entry.path)}">${storageFilesEsc(entry.path)} · ${formatBytes(entry.bytes)} · ${new Date(entry.deletedAt).toLocaleString()}</span><button class="btn btn--ghost btn--sm" type="button" data-file-trash-restore="${storageFilesEsc(entry.trashId)}">恢复</button><button class="btn btn--ghost btn--sm" type="button" data-file-trash-purge="${storageFilesEsc(entry.trashId)}">彻底删除</button></div>`).join('') : '<p class="fineprint">回收站为空</p>';
      storageFilesState.trashLoaded = true;
    } catch (error) {
      if (seq !== storageFilesState.trashSeq) return;
      const box = $('#storage-files-trash'); if (box) box.innerHTML = `<p class="bank-error">读取回收站失败：${storageFilesEsc(error?.message ?? error)}</p>`;
    }
  }
  async function storageFilesDownload(pathValue, name) {
    try {
      const response = await fetch(`${API_V2}/storage/files/download?path=${encodeURIComponent(pathValue)}`);
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `下载失败 HTTP ${response.status}`); }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = name || 'download'; link.style.display = 'none';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  async function storageFileAction(action, name) {
    const pathValue = storageFilesState.path ? `${storageFilesState.path}/${name}` : name;
    try {
      if (action === 'enter') { await refreshStorageFiles(pathValue); return; }
      if (action === 'download') { await storageFilesDownload(pathValue, name); return; }
      if (action === 'rename') {
        const next = await askText({ title: '重命名', value: name }); if (!next) return;
        const trimmed = next.trim();
        if (trimmed === name) return;
        if (trimmed === '') throw new Error('名称不能为空');
        const result = await apiJson(`${API_V2}/storage/files/rename`, { method: 'POST', body: { path: pathValue, name: trimmed } });
        if (result.ok !== true) throw new Error(result.error || result.message || '重命名失败');
        showToast(`已重命名为 ${trimmed}`);
        await refreshStorageFiles(storageFilesState.path);
        return;
      }
      if (action === 'reveal') {
        const result = await apiJson(`${API_V2}/storage/files/reveal`, { method: 'POST', body: { path: pathValue } });
        if (result.ok !== true) throw new Error(result.error || result.message || '打开失败');
        return;
      }
      if (action === 'lock') {
        const entry = storageFilesState.entries.find((item) => item.name === name); const locked = entry?.locked === true;
        if (!window.confirm(locked ? `解锁 ${name}？` : `锁定 ${name}？子目录也会受保护。`)) return;
        const note = locked ? '' : (await askText({ title: '锁定备注（可空）', placeholder: '例如：期末定稿' }) ?? '');
        const result = await apiJson(`${API_V2}/storage/files/lock`, { method: 'POST', body: { path: pathValue, locked: !locked, recursive: true, note } });
        if (result.ok !== true) throw new Error(result.error || result.message || '操作失败');
        showToast(locked ? `已解锁 ${name}` : `已锁定 ${name}`);
        await refreshStorageFiles(storageFilesState.path);
        return;
      }
      if (action === 'delete') {
        if (!window.confirm(`删除 ${name}？将移动到文件回收站，可恢复。`)) return;
        const result = await apiJson(`${API_V2}/storage/files/delete`, { method: 'POST', body: { path: pathValue } });
        if (result.ok !== true) throw new Error(result.error || result.message || '删除失败');
        showToast(`已删除 ${name}，可在文件回收站恢复`);
        await Promise.all([refreshStorageFiles(storageFilesState.path, storageFilesState.page), refreshStorageTrash()]);
        void refreshStorage({ silent: true });
        return;
      }
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }
  /** 侧栏存储卡片：不依赖弹窗打开，刷新后即填充（弹窗内渲染也复用）。 */
  function renderStorageSidebar(data) {
    if (!data || data.ok !== true) return;
    const categories = data.categories ?? {};
    const bytesOf = (key) => Number(categories[key]?.bytes ?? 0);
    setText('storage-used', formatBytes(data.usedBytes));
    setText('storage-bank', formatBytes(bytesOf('bank')));
    setText('storage-jobs', formatBytes(bytesOf('jobs') + bytesOf('wordGua')));
    setText('storage-other', formatBytes(bytesOf('templates') + bytesOf('drafts') + bytesOf('preview') + bytesOf('build')));
    setText('storage-snapshots', formatBytes(bytesOf('snapshots')));
  }
  function renderStorage(data) {
    storageState.data = data;
    renderStorageSidebar(data);
    setText('storage-total-label', `${formatBytes(data.usedBytes)} / ${formatBytes(data.quotaBytes)}`);
    setText('storage-free-label', `${Object.keys(data.categories ?? {}).length} 个分类`);
    const bar = $('#storage-bar-fill'); if (bar) bar.style.width = `${Math.min(100, (Number(data.usedBytes) / Math.max(1, Number(data.quotaBytes))) * 100)}%`;
    const labels = { bank: '题库', templates: '模板', drafts: '草稿', inbox: '收件箱', inboxDone: '收件箱已处理', preview: '预览缓存', build: '导出工程', jobs: '任务', wordGua: 'Word → guaTeX', workbench: '题目精修', oneStep: '智能入库', solveDraft: '快速求解', judge: '判卷', snapshots: '快照', storage: '存储回收站', trash: '回收站' };
    const fill = (id, keys) => {
      const grid = $(id); if (!grid) return; grid.replaceChildren();
      for (const [key, value] of Object.entries(data.categories ?? {})) {
        if (keys && !keys.includes(key)) continue;
        const cell = document.createElement('div'); cell.className = 'storage-cell';
        const strong = document.createElement('strong'); strong.textContent = labels[key] || key;
        const span = document.createElement('span'); span.textContent = `${formatBytes(value.bytes)} · ${value.files} 个文件`;
        cell.append(strong, span); grid.appendChild(cell);
      }
    };
    fill('#storage-categories');
    fill('#storage-bank-categories', ['bank', 'templates', 'drafts', 'build']);
    const jobList = $('#storage-jobs-list');
    if (jobList) {
      jobList.replaceChildren();
      const jobs = [...(data.jobs ?? [])].sort((a, b) => Number(b.bytes) - Number(a.bytes));
      if (!jobs.length) { const p = document.createElement('p'); p.className = 'fineprint'; p.textContent = '没有任务'; jobList.appendChild(p); }
      for (const job of jobs) {
        const row = document.createElement('div'); row.className = 'storage-job-row'; row.dataset.status = job.status;
        const strong = document.createElement('strong'); strong.textContent = job.id;
        const meta = document.createElement('span'); meta.textContent = `${formatBytes(job.bytes)} · ${job.status}${job.pinned ? ' · 固定' : ''}`;
        const open = document.createElement('button'); open.className = 'btn btn--ghost btn--sm'; open.type = 'button'; open.textContent = '打开文件夹';
        open.addEventListener('click', async () => {
          try {
            const detail = await apiJson(`${API_V2}/jobs/${encodeURIComponent(job.id)}`);
            if (detail.ok !== true) throw new Error(detail.error || detail.message || '任务不存在');
            if (!detail.job?.dir) throw new Error('任务没有可打开的任务目录');
            const revealed = await apiJson(`${API_V2}/jobs/${encodeURIComponent(job.id)}/actions/reveal`, { method: 'POST' });
            if (revealed.ok !== true) throw new Error(revealed.error || revealed.message || '打开失败');
          } catch (error) { window.alert(error?.message ?? String(error)); }
        });
        const pin = document.createElement('button'); pin.className = 'btn btn--ghost btn--sm'; pin.type = 'button'; pin.textContent = job.pinned ? '取消固定' : '固定';
        pin.disabled = Boolean(job.legacy);
        pin.addEventListener('click', async () => {
          const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(job.id)}/actions/${job.pinned ? 'unpin' : 'pin'}`, { method: 'POST' });
          if (result.ok !== true) window.alert(result.error || result.message || '操作失败');
          void refreshStorage();
        });
        row.append(strong, meta, open, pin); jobList.appendChild(row);
      }
    }
    const list = $('#storage-snapshot-list');
    if (list) {
      list.replaceChildren();
      const snapshots = data.snapshots ?? [];
      setText('storage-snapshot-count', `${snapshots.length} / 2`);
      if (!snapshots.length) { const p = document.createElement('p'); p.className = 'fineprint'; p.textContent = '还没有快照'; list.appendChild(p); }
      for (const snap of snapshots) {
        const row = document.createElement('div'); row.className = 'storage-snapshot-row';
        const title = document.createElement('strong'); title.textContent = snap.id;
        const meta = document.createElement('span'); meta.textContent = `${formatBytes(snap.bytes)} · ${new Date(snap.createdAt).toLocaleString()}`;
        const download = document.createElement('button'); download.className = 'btn btn--ghost btn--sm'; download.type = 'button'; download.textContent = '下载';
        download.addEventListener('click', () => { void downloadUrl(`${API_V2}/storage/snapshots/${encodeURIComponent(snap.id)}/download`, `${snap.id}.zip`); });
        const restore = document.createElement('button'); restore.className = 'btn btn--ghost btn--sm'; restore.type = 'button'; restore.textContent = '恢复';
        restore.addEventListener('click', async () => { if (!window.confirm('恢复这个快照会覆盖题库中的对应数据，继续？')) return; const result = await apiJson(`${API_V2}/storage/snapshots/${encodeURIComponent(snap.id)}/restore`, { method: 'POST' }); if (result.ok !== true) window.alert(result.error || '恢复失败'); else { window.alert('快照已恢复'); void refreshStorage(); } });
        const del = document.createElement('button'); del.className = 'btn btn--ghost btn--sm'; del.type = 'button'; del.textContent = '删除';
        del.addEventListener('click', async () => { if (!window.confirm('删除这个快照？')) return; const result = await apiJson(`${API_V2}/storage/snapshots/${encodeURIComponent(snap.id)}`, { method: 'DELETE' }); if (result.ok !== true) window.alert(result.error || '删除失败'); else void refreshStorage(); });
        row.append(title, meta, download, restore, del); list.appendChild(row);
      }
    }
    const settings = data.settings ?? {};
    const setChecked = (id, value) => { const node = $(id); if (node) node.checked = value === true; };
    setChecked('#storage-auto-cleanup', settings.autoCleanup);
    setChecked('#storage-auto-snapshot', settings.autoSnapshot);
    for (const [id, value] of [['#storage-retention-done', settings.retention?.doneDays], ['#storage-retention-failed', settings.retention?.failedDays], ['#storage-retention-cancelled', settings.retention?.cancelledDays], ['#storage-retention-trash', settings.retention?.trashDays], ['#storage-retention-build', settings.retention?.buildDays ?? 30], ['#storage-retention-card', settings.retention?.cardDays ?? 30]]) {
      const node = $(id); if (node) node.value = String(value ?? '');
    }
    const quota = $('#storage-quota-gb'); if (quota) quota.value = String(Math.round((settings.quotaBytes ?? 0) / 1024 ** 3));
  }

  function setStorageHint(text, isError = false) {
    const node = $('#storage-hint'); if (!node) return;
    node.textContent = text;
    node.classList.toggle('is-error', isError === true);
    storageState.hintError = isError === true;
  }
  async function refreshStorage(options = {}) {
    const silent = options.silent === true;
    if (storageState.inflight) { storageState.queued = true; return storageState.inflight; }
    const run = (async () => {
      try {
        const data = await apiJson(`${API_V2}/storage`);
        if (!data || data.ok !== true) throw new Error(data?.error || data?.message || '读取失败');
        storageState.loaded = true;
        storageState.data = data;
        if (isDialogOpen($('#storage-modal'))) {
          renderStorage(data);
          if (storageState.hintError) setStorageHint(STORAGE_HINT_DEFAULT, false);
        } else {
          renderStorageSidebar(data);
        }
      } catch (error) {
        if (!silent && isDialogOpen($('#storage-modal'))) setStorageHint(`读取存储信息失败：${error?.message ?? error}`, true);
      } finally {
        storageState.inflight = null;
        if (storageState.queued) { storageState.queued = false; if (isDialogOpen($('#storage-modal'))) void refreshStorage(); }
      }
    })();
    storageState.inflight = run;
    return run;
  }
  function openStorage() {
    const modal = $('#storage-modal'); if (!modal) return;
    openDialogNode(modal);
    if (!storageState.loaded) setStorageHint('读取中…');
    void refreshStorage();
  }
  function closeStorage() { closeDialogNode($('#storage-modal')); }
  function activateStorageTab(tab) {
    document.querySelectorAll('[data-storage-tab]').forEach((node) => node.classList.toggle('is-active', node.dataset.storageTab === tab));
    document.querySelectorAll('[data-storage-panel]').forEach((panel) => { panel.hidden = panel.dataset.storagePanel !== tab; });
    if (tab === 'files') {
      if (!storageFilesState.loaded) void refreshStorageFiles(storageFilesState.path, storageFilesState.page);
      if (!storageFilesState.trashLoaded) void refreshStorageTrash();
    }
  }
  const JOB_TYPE_LABELS = {
    judge: '判卷任务', cards: '答题卡生成', scans: '答题卡扫描', 'judge-keys': '整卷解析',
    'intake': '统一识别', 'solve-draft': '快速求解', solve: '题目精修', pdf2img: 'PDF 转图片',
    toolbox: '工具箱任务'
  };
  const JOB_TOOL_LABELS = Object.fromEntries(TOOL_REGISTRY.map((tool) => [tool.jobId, tool.label]));
  for (const [key, label] of Object.entries(JOB_TYPE_LABELS)) { if (!JOB_TOOL_LABELS[key]) JOB_TOOL_LABELS[key] = label; }
  Object.assign(JOB_TOOL_LABELS, { 'image-analyze': '图片分析', 'image-prep': '图片预处理', image: '图片预处理', columns: 'LaTeX 分栏' });

  function jobStatusNormalized(job) {
    const raw = String(job?.status ?? '').trim();
    if (raw === '') return 'unknown';
    if (raw === 'error') return 'failed';
    if (raw === 'finished') return 'done';
    return raw;
  }
  function jobGroup(job) {
    const group = job?.statusGroup;
    if (group === 'running' || group === 'waiting' || group === 'terminal') return group;
    const status = jobStatusNormalized(job);
    if (status === 'queued' || status === 'running') return 'running';
    if (status === 'waiting-user' || status === 'waiting-figures' || status === 'waiting-pdf') return 'waiting';
    if (['done', 'failed', 'cancelled', 'partial'].includes(status)) return 'terminal';
    return 'unknown';
  }
  function jobIsActive(job) { const group = jobGroup(job); return group === 'running' || group === 'waiting'; }
  function jobIsRunning(job) { return jobGroup(job) === 'running'; }
  function jobIsPdf(job) { return job?.type === 'pdf2img' || job?.pdf === true; }
  function jobCap(job, key, fallback = false) { return job?.capabilities && typeof job.capabilities[key] === 'boolean' ? job.capabilities[key] : fallback; }
  function jobToolLabel(job) { return JOB_TOOL_LABELS[job?.toolId] || JOB_TOOL_LABELS[job?.type] || job?.typeLabel || job?.toolId || job?.type || ''; }
  function jobCanCancel(job) {
    if (jobIsPdf(job)) return jobCap(job, 'cancel', jobIsRunning(job));
    return jobCap(job, 'cancel', jobIsActive(job));
  }
  function jobCanRetry(job) {
    if (jobIsPdf(job)) return jobCap(job, 'retry', false);
    return jobCap(job, 'retry', ['failed', 'cancelled'].includes(jobStatusNormalized(job)));
  }
  function jobCanDelete(job) {
    if (jobIsActive(job)) return false;
    return jobCap(job, 'delete', !jobIsPdf(job));
  }
  function jobCanReveal(job) { return jobCap(job, 'reveal', Boolean(job?.dir)); }
  function jobCanArchive(job) { return jobCap(job, 'archive', jobStatusNormalized(job) === 'done' && Boolean(job?.dir)); }
  function jobCapabilitiesSignature(job) {
    const caps = job?.capabilities ?? {};
    return Object.keys(caps).filter((key) => caps[key] === true).join(',');
  }

  const jobsState = {
    timer: 0, all: [], byId: new Map(), filter: 'all', tool: 'all', query: '', page: 1, pageSize: 10,
    signature: '', scrollingUntil: 0, pending: 0, scrollBound: false, loaded: false, error: '',
    inflight: null, reloadQueued: false, rows: new Map(), searchTimer: 0
  };
  const jobRowRefs = new WeakMap();

  function jobMatches(job) {
    if (jobsState.filter === 'active') {
      if (!jobIsActive(job)) return false;
    } else if (jobsState.filter === 'done') {
      const status = jobStatusNormalized(job);
      if (status !== 'done' && status !== 'partial') return false;
    } else if (jobsState.filter !== 'all') {
      if (jobStatusNormalized(job) !== jobsState.filter) return false;
    }
    if (jobsState.tool !== 'all') {
      const tool = String(job.toolId || job.type || '');
      if (tool !== jobsState.tool) return false;
    }
    const query = jobsState.query.trim().toLowerCase();
    if (query !== '' && !`${job.title ?? ''} ${job.id ?? ''} ${job.toolId ?? ''} ${job.type ?? ''}`.toLowerCase().includes(query)) return false;
    return true;
  }
  function setJobsStatus(text, isError = false) {
    const node = $('#jobs-status'); if (!node) return;
    const next = String(text ?? '');
    const kind = isError ? '1' : '0';
    if ((node.dataset.text ?? '') === next && (node.dataset.kind ?? '0') === kind && (next === '' ? node.hidden : !node.hidden)) return;
    node.dataset.text = next; node.dataset.kind = kind;
    node.textContent = next;
    node.hidden = next === '';
    node.classList.toggle('bank-error', isError);
  }
  function syncJobsToolOptions(jobs) {
    const select = $('#jobs-tool-filter'); if (!select) return;
    const known = new Set([...select.options].map((option) => option.value));
    for (const job of jobs) {
      const tool = String(job.toolId || job.type || '');
      if (tool === '' || known.has(tool)) continue;
      known.add(tool);
      const option = document.createElement('option');
      option.value = tool; option.textContent = jobToolLabel(job) || tool;
      select.appendChild(option);
    }
  }
  function renderJobsStats(jobs) {
    let running = 0, done = 0;
    for (const job of jobs) {
      if (jobIsActive(job)) { running += 1; continue; }
      const status = jobStatusNormalized(job);
      if (status === 'done' || status === 'partial') done += 1;
    }
    setText('sidebar-tasks-total', jobs.length);
    setText('sidebar-tasks-running', running);
    setText('sidebar-tasks-done', done);
  }
  function renderJobsPagination(total, pages, page) {
    const box = $('#jobs-pagination'); if (!box) return;
    const sig = `${total}|${pages}|${page}`;
    if (box.dataset.signature === sig) return;
    box.dataset.signature = sig;
    if (pages <= 1) { box.innerHTML = `<span>共 ${total} 个任务</span>`; return; }
    const nums = new Set([1, pages, page, page - 1, page + 1, page - 2, page + 2]);
    const ordered = [...nums].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
    const buttons = ordered.map((n, index) => {
      const prev = ordered[index - 1];
      return `${prev && n - prev > 1 ? '<span>…</span>' : ''}<button type="button" data-jobs-page="${n}" class="${n === page ? 'is-active' : ''}">${n}</button>`;
    }).join('');
    box.innerHTML = `<span>共 ${total} 个任务 · 第 ${page}/${pages} 页</span><div class="pager-btns"><button type="button" data-jobs-page="${page - 1}"${page <= 1 ? ' disabled' : ''}>‹</button>${buttons}<button type="button" data-jobs-page="${page + 1}"${page >= pages ? ' disabled' : ''}>›</button></div>`;
  }

  function makeJobButton(label, onClick, options = {}) {
    const button = document.createElement('button');
    button.className = 'btn btn--ghost btn--sm'; button.type = 'button'; button.textContent = label;
    if (options.disabled) button.disabled = true;
    button.addEventListener('click', onClick);
    return button;
  }
  /** 行内 / 详情动作：确认 → 忙碌 → 校验 → 失败提示 → 强制刷新列表。 */
  async function runJobAction(button, request, options = {}) {
    if (options.confirmText && !window.confirm(options.confirmText)) return false;
    return withButtonBusy(button, async () => {
      let ok = false;
      try {
        const result = await request();
        if (result?.ok !== true) throw new Error(result?.error || result?.message || options.errorText || '操作失败');
        ok = true;
        if (options.successText) showToast(options.successText);
      } catch (error) {
        window.alert(`${options.errorText || '操作失败'}：${error?.message ?? error}`);
      } finally {
        void refreshJobs(true);
      }
      return ok;
    });
  }
  function jobActionsSignature(job) {
    return [
      jobStatusNormalized(job), jobGroup(job), jobIsPdf(job) ? 1 : 0, job.legacy ? 1 : 0,
      job.toolId || '', job.type || '', jobCapabilitiesSignature(job),
      Object.keys(job.outputUrls ?? {}).length, job.dir ? 1 : 0
    ].join('|');
  }
  function jobRowSignature(job) {
    const percent = Math.max(0, Math.min(100, Number(job.progress?.percent ?? 0)));
    return [
      jobStatusNormalized(job), jobGroup(job), percent, job.progress?.stage ?? job.stage ?? '',
      job.title || job.id, jobToolLabel(job), job.updatedAt || job.createdAt || '', job.dir || '',
      jobActionsSignature(job)
    ].join('\u0001');
  }
  function renderJobActions(actions, job) {
    const id = job.id;
    const status = jobStatusNormalized(job);
    const latest = () => jobsState.byId.get(id) || job;
    const buttons = [];
    buttons.push(makeJobButton('详情', () => { void openJobDetail(latest()); }));
    const firstUrl = Object.values(job.outputUrls ?? {})[0];
    buttons.push(makeJobButton('打开产物', () => { if (firstUrl) window.open(firstUrl, '_blank', 'noopener'); }, { disabled: !firstUrl || !['done', 'partial'].includes(status) }));
    if (job.toolId === 'ocr' && status === 'done') buttons.push(makeJobButton('打开 OCR', () => { void openOcrFromJob(id); }));
    if (jobIsPdf(job)) {
      buttons.push(makeJobButton('打开 PDF 工作台', () => { closeJobs(); openPdf2Img(); }));
      if (jobCanCancel(job)) {
        buttons.push(makeJobButton('取消 PDF', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}/actions/cancel`, { method: 'POST' }), { errorText: '取消 PDF 失败' }); }));
      }
    }
    if (job.toolId === 'docx-images') buttons.push(makeJobButton('打开 docx', () => { void openDocxFromJob(id); }));
    if (job.toolId === 'format') buttons.push(makeJobButton('打开格式清洗', () => { openFormatFromJob(latest()); }));
    if (jobCanReveal(job)) {
      buttons.push(makeJobButton('打开文件夹', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}/actions/reveal`, { method: 'POST' }), { errorText: '打开文件夹失败' }); }));
    }
    if (!jobIsPdf(job) && ['done', 'partial'].includes(status) && jobCanArchive(job)) {
      buttons.push(makeJobButton('下载 ZIP', () => { void downloadUrl(`${API_V2}/jobs/${encodeURIComponent(id)}/archive`, `${id}.zip`); }));
    }
    if (!jobIsPdf(job) && jobCanCancel(job)) {
      buttons.push(makeJobButton('取消', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}/actions/cancel`, { method: 'POST' }), { errorText: '取消失败' }); }));
    }
    if (!jobIsPdf(job) && jobCanRetry(job)) {
      buttons.push(makeJobButton('重试', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}/actions/retry`, { method: 'POST' }), { errorText: '重试失败' }); }));
    }
    buttons.push(makeJobButton('删除', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }), { confirmText: '删除这个任务？', errorText: '删除失败' }); }, { disabled: !jobCanDelete(job) }));
    actions.replaceChildren(...buttons);
  }
  function patchJobRow(row, job) {
    const refs = jobRowRefs.get(row); if (!refs) return;
    const status = jobStatusNormalized(job);
    const percent = Math.max(0, Math.min(100, Number(job.progress?.percent ?? 0)));
    row.dataset.status = status;
    refs.title.textContent = job.title || job.id;
    refs.meta.textContent = `${jobToolLabel(job)} · ${jobStatusText(status)} · ${percent}% · ${job.progress?.stage ?? job.stage ?? ''}`;
    const updated = job.updatedAt || job.createdAt;
    refs.date.textContent = `${updated ? new Date(updated).toLocaleString() : ''} · ${job.dir || ''}`;
    refs.fill.style.width = `${percent}%`;
    const actionsSig = jobActionsSignature(job);
    if (refs.actionsSig !== actionsSig) { refs.actionsSig = actionsSig; renderJobActions(refs.actions, job); }
  }
  function createJobRow(job) {
    const row = document.createElement('div');
    row.className = 'job-row'; row.dataset.jobId = job.id;
    const title = document.createElement('h4');
    const meta = document.createElement('small');
    const date = document.createElement('small');
    const bar = document.createElement('div'); bar.className = 'job-progress';
    const fill = document.createElement('i'); bar.appendChild(fill);
    const actions = document.createElement('div'); actions.className = 'job-actions';
    row.append(title, meta, date, bar, actions);
    jobRowRefs.set(row, { title, meta, date, fill, actions, actionsSig: '' });
    patchJobRow(row, job);
    return row;
  }

  function renderJobs(jobs) {
    jobsState.all = jobs;
    jobsState.byId = new Map(jobs.map((job) => [job.id, job]));
    syncJobsToolOptions(jobs);
    renderJobsStats(jobs);
    const list = $('#jobs-list');
    if (!list) return;
    const filtered = [];
    for (const job of jobs) if (jobMatches(job)) filtered.push(job);
    const pages = Math.max(1, Math.ceil(filtered.length / jobsState.pageSize));
    jobsState.page = Math.max(1, Math.min(pages, jobsState.page));
    const visible = filtered.slice((jobsState.page - 1) * jobsState.pageSize, jobsState.page * jobsState.pageSize);
    renderJobsPagination(filtered.length, pages, jobsState.page);
    if (!filtered.length) {
      jobsState.rows.clear();
      const empty = document.createElement('p'); empty.className = 'fineprint';
      empty.textContent = jobs.length ? '没有符合筛选条件的任务' : '还没有工具箱任务';
      const current = list.firstElementChild;
      if (!(list.childElementCount === 1 && current?.tagName === 'P' && current.textContent === empty.textContent)) list.replaceChildren(empty);
      return;
    }
    const scrollTop = list.scrollTop;
    const keep = new Set();
    const nextRows = [];
    for (const job of visible) {
      keep.add(job.id);
      const sig = jobRowSignature(job);
      let row = jobsState.rows.get(job.id);
      if (!row) { row = createJobRow(job); row.dataset.signature = sig; jobsState.rows.set(job.id, row); }
      else if (row.dataset.signature !== sig) { patchJobRow(row, job); row.dataset.signature = sig; }
      nextRows.push(row);
    }
    for (const id of [...jobsState.rows.keys()]) if (!keep.has(id)) jobsState.rows.delete(id);
    const current = Array.from(list.children);
    const sameOrder = current.length === nextRows.length && nextRows.every((row, index) => current[index] === row);
    if (!sameOrder) list.replaceChildren(...nextRows);
    list.scrollTop = scrollTop;
  }

  async function refreshJobs(force = false) {
    const modalOpen = isDialogOpen($('#jobs-modal'));
    if (modalOpen && !force && Date.now() < jobsState.scrollingUntil) {
      if (!jobsState.pending) {
        jobsState.pending = window.setTimeout(() => { jobsState.pending = 0; void refreshJobs(true); }, Math.max(120, jobsState.scrollingUntil - Date.now() + 30));
      }
      return;
    }
    if (jobsState.inflight) {
      if (force || modalOpen) jobsState.reloadQueued = true;
      return jobsState.inflight;
    }
    const run = (async () => {
      try {
        const result = await apiJson(`${API_V2}/jobs?type=all&limit=200`);
        if (result.ok !== true) throw new Error(result.error || result.message || '读取失败');
        const jobs = (result.jobs ?? []).map((job) => ({ ...job, unifiedType: job.type, toolId: job.toolId || job.type, title: job.title || job.itemId || job.id }));
        jobsState.error = '';
        const signature = jobs.map((job) => `${job.id}:${jobStatusNormalized(job)}:${job.progress?.percent ?? 0}:${job.title || ''}:${job.updatedAt || ''}:${jobCapabilitiesSignature(job)}`).join('|');
        const changed = signature !== jobsState.signature;
        jobsState.signature = signature;
        const nowOpen = isDialogOpen($('#jobs-modal'));
        if (changed || force) {
          jobsState.all = jobs; jobsState.byId = new Map(jobs.map((job) => [job.id, job]));
          if (nowOpen) { jobsState.loaded = true; renderJobs(jobs); }
          else { syncJobsToolOptions(jobs); renderJobsStats(jobs); }
        }
        if (nowOpen) setJobsStatus('');
      } catch (error) {
        const message = error?.message ?? String(error);
        jobsState.error = message;
        if (isDialogOpen($('#jobs-modal'))) setJobsStatus(`读取任务列表失败：${message}`, true);
      } finally {
        jobsState.inflight = null;
        if (jobsState.reloadQueued) { jobsState.reloadQueued = false; void refreshJobs(true); }
        if (isDialogOpen($('#jobs-modal'))) armJobsPoll();
      }
    })();
    jobsState.inflight = run;
    return run;
  }
  function armJobsPoll() {
    window.clearTimeout(jobsState.timer); jobsState.timer = 0;
    if (!isDialogOpen($('#jobs-modal'))) return;
    const delay = jobsState.all.some(jobIsActive) ? 3200 : 12000;
    jobsState.timer = window.setTimeout(async () => {
      jobsState.timer = 0;
      if (!isDialogOpen($('#jobs-modal'))) return;
      if (document.hidden) { armJobsPoll(); return; }
      await refreshJobs();
      if (!jobsState.timer && isDialogOpen($('#jobs-modal'))) armJobsPoll();
    }, delay);
  }
  function clearJobsRuntime() {
    window.clearTimeout(jobsState.timer); jobsState.timer = 0;
    if (jobsState.pending) { window.clearTimeout(jobsState.pending); jobsState.pending = 0; }
    if (jobsState.searchTimer) { window.clearTimeout(jobsState.searchTimer); jobsState.searchTimer = 0; }
    jobsState.scrollingUntil = 0;
  }
  function closeJobDetail() { closeDialogNode($('#job-detail-modal')); }

  let jobDetailSeq = 0;
  function renderJobDetail(detail, fetchError = '') {
    const body = $('#job-detail-body'); if (!body) return;
    const status = jobStatusNormalized(detail);
    const title = $('#job-detail-title'); if (title) title.textContent = `${detail.title || detail.id} · ${detail.id}`;
    const rows = [
      ['工具', detail.toolId], ['状态', jobStatusText(status)], ['进度', `${detail.progress?.percent ?? 0}% ${detail.progress?.stage ?? detail.stage ?? ''}`],
      ['创建', detail.createdAt ? new Date(detail.createdAt).toLocaleString() : ''], ['开始', detail.startedAt ? new Date(detail.startedAt).toLocaleString() : ''],
      ['结束', detail.finishedAt ? new Date(detail.finishedAt).toLocaleString() : ''], ['目录', detail.dir || ''],
      ['错误', detail.error || '']
    ];
    const dl = document.createElement('dl'); dl.className = 'job-detail-grid';
    for (const [key, value] of rows) { const dt = document.createElement('dt'); dt.textContent = key; const dd = document.createElement('dd'); dd.textContent = value ?? ''; dl.append(dt, dd); }
    body.replaceChildren();
    if (fetchError) { const warn = document.createElement('p'); warn.className = 'bank-error'; warn.textContent = `详情读取失败，已显示列表摘要：${fetchError}`; body.appendChild(warn); }
    body.appendChild(dl);
    const outputs = Object.entries(detail.outputUrls ?? {});
    if (outputs.length) { const pre = document.createElement('pre'); pre.className = 'job-detail-pre'; pre.textContent = outputs.map(([name, url]) => `${name}: ${url}`).join('\n'); body.appendChild(pre); }
    if (Array.isArray(detail.logs) && detail.logs.length) { const pre = document.createElement('pre'); pre.className = 'job-detail-pre'; pre.textContent = detail.logs.slice(-20).map((line) => `[${line.at?.slice(11, 19) ?? ''}] ${line.text}`).join('\n'); body.appendChild(pre); }
    const actions = document.createElement('div'); actions.className = 'job-detail-actions';
    actions.appendChild(makeJobButton('打开文件夹', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(detail.id)}/actions/reveal`, { method: 'POST' }), { errorText: '打开文件夹失败' }); }, { disabled: !jobCanReveal(detail) }));
    if (!jobIsPdf(detail) && ['done', 'partial'].includes(status) && jobCanArchive(detail)) {
      actions.appendChild(makeJobButton('下载 ZIP', () => { void downloadUrl(`${API_V2}/jobs/${encodeURIComponent(detail.id)}/archive`, `${detail.id}.zip`); }));
    }
    if (!jobIsPdf(detail) && jobCanRetry(detail)) {
      actions.appendChild(makeJobButton('重试', (event) => { void runJobAction(event.currentTarget, () => apiJson(`${API_V2}/jobs/${encodeURIComponent(detail.id)}/actions/retry`, { method: 'POST' }), { errorText: '重试失败' }).then(() => closeJobDetail()); }));
    }
    body.appendChild(actions);
    const foot = $('#job-detail-foot'); if (foot) foot.textContent = detail.error ? `错误：${detail.error}` : '任务详情来自 job.json';
  }
  async function openJobDetail(job) {
    const modal = $('#job-detail-modal'); if (!modal) return;
    const seq = ++jobDetailSeq;
    const title = $('#job-detail-title'); if (title) title.textContent = `${job.title || job.id} · ${job.id}`;
    const body = $('#job-detail-body'); if (body) { body.replaceChildren(); const loading = document.createElement('p'); loading.className = 'fineprint'; loading.textContent = '读取任务详情…'; body.appendChild(loading); }
    const foot = $('#job-detail-foot'); if (foot) foot.textContent = '';
    openDialogNode(modal);
    let detail = job;
    let fetchError = '';
    if (!jobIsPdf(job)) {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(job.id)}`);
      if (seq !== jobDetailSeq) return;
      if (result.ok === true && result.job) detail = { ...result.job, unifiedType: job.unifiedType };
      else fetchError = result.error || result.message || '读取失败';
    }
    if (seq !== jobDetailSeq) return;
    renderJobDetail(detail, fetchError);
  }

  async function openDocxFromJob(id) {
    closeJobs();
    openQuickTool('docx');
    try {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}`);
      if (result.ok !== true) throw new Error(result.error || '任务不存在');
      const job = result.job;
      quickTool.docxJob = job;
      const images = job.result?.images ?? [];
      quickToolGallery('#quick-docx-gallery', images.map((image) => ({ ...image, data: image.url })));
      quickToolSetText('#quick-docx-state', `任务 ${job.id} · ${images.length} 张`);
      const preview = $('#quick-docx-preview'); if (preview) preview.disabled = !job.outputUrls?.preview;
    } catch (error) { quickToolSetText('#quick-docx-state', `打开失败：${error?.message ?? error}`); }
  }

  function openFormatFromJob(job) {
    closeJobs();
    openQuickTool('format');
    const out = $('#quick-format-output'); if (out) out.value = job.result?.text ?? '';
    const input = $('#quick-format-input'); if (input && !input.value) input.value = job.result?.text ?? '';
    quickToolSetText('#quick-format-state', `任务 ${job.id}`);
  }


  async function openOcrFromJob(id) {
    closeJobs();
    openQuickTool('ocr');
    try {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}`);
      if (result.ok !== true) throw new Error(result.error || '任务不存在');
      const job = result.job;
      quickTool.ocrJob = job;
      const out = $('#quick-ocr-output'); if (out) out.value = job.result?.text ?? '';
      const state = $('#quick-ocr-state'); if (state) state.textContent = `任务 ${job.id}`;
      const jobNode = $('#quick-ocr-job'); if (jobNode) jobNode.textContent = `任务：${job.id}`;
      if (job.inputUrl) {
        const response = await fetch(job.inputUrl);
        const blob = await response.blob();
        const data = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(blob); });
        quickTool.ocrData = data;
        const img = $('#quick-ocr-preview'); if (img) { img.src = data; img.hidden = false; }
        const empty = $('#quick-ocr-empty'); if (empty) empty.hidden = true;
      }
      renderOcrPreview();
      const run = $('#quick-ocr-run'); if (run) run.disabled = !quickTool.ocrData;
    } catch (error) { quickToolSetText('#quick-ocr-state', `打开失败：${error?.message ?? error}`); }
  }

  const catalogEditor = { tab: 'knowledge', knowledge: null, catalog: null, busy: false, selected: null };

  function openCatalogEditor() {
    const modal = $('#catalog-editor-modal');
    if (!modal) return;
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal(); else modal.setAttribute('open', '');
    void loadCatalogEditor();
  }
  function closeCatalogEditor() {
    const modal = $('#catalog-editor-modal'); if (!modal) return;
    if (typeof modal.close === 'function' && modal.open) modal.close(); modal.hidden = true;
  }
  async function loadCatalogEditor() {
    catalogEditor.busy = true; setText('catalog-editor-state','读取中…');
    try {
      const [knowledge, catalog] = await Promise.all([apiJson(`${API_PREFIX}/knowledge-points`), apiJson(`${API_PREFIX}/catalog?refresh=1`)]);
      catalogEditor.knowledge = knowledge.ok ? JSON.parse(JSON.stringify({ libraries: knowledge.libraries, groups: knowledge.groups, points: knowledge.points })) : null;
      catalogEditor.catalog = catalog.ok ? JSON.parse(JSON.stringify({ books: catalog.books })) : null;
      setText('catalog-editor-state', '已读取');
      renderCatalogEditor();
    } catch (error) { setText('catalog-editor-state', `读取失败：${error?.message ?? error}`); }
    finally { catalogEditor.busy = false; }
  }
  function editorActionButtons(kind, id) {
    return `<span class="tree-actions"><button type="button" data-editor-action="rename" data-editor-kind="${kind}" data-editor-id="${escapeHtml(id)}">改名</button><button type="button" data-editor-action="add" data-editor-kind="${kind}" data-editor-id="${escapeHtml(id)}">＋</button><button type="button" data-editor-action="delete" data-editor-kind="${kind}" data-editor-id="${escapeHtml(id)}">删除</button></span>`;
  }
  function renderCatalogEditor() {
    const tree = $('#catalog-editor-tree'); if (!tree) return;
    const html = [];
    if (catalogEditor.tab === 'knowledge') {
      for (const library of catalogEditor.knowledge?.libraries ?? []) {
        html.push(`<div class="catalog-editor-node"><strong>${escapeHtml(library.name)}</strong>${editorActionButtons('library', library.id)}</div><div class="catalog-editor-children">`);
        const groups = (catalogEditor.knowledge.groups ?? []).filter((group) => group.library === library.id);
        for (const group of groups) {
          html.push(`<div class="catalog-editor-node"><strong>${escapeHtml(group.name)}</strong>${editorActionButtons('group', group.id)}</div><div class="catalog-editor-children">`);
          for (const point of (catalogEditor.knowledge.points ?? []).filter((entry) => entry.library === library.id && (entry.path.at(-1) ?? '') === group.name)) {
            html.push(`<div class="catalog-editor-node">• ${escapeHtml(point.name)}${editorActionButtons('point', point.id)}</div>`);
          }
          html.push('</div>');
        }
        html.push('</div>');
      }
    } else {
      for (const book of catalogEditor.catalog?.books ?? []) {
        html.push(`<div class="catalog-editor-node"><strong>${escapeHtml(book.name)}</strong>${editorActionButtons('book', book.id)}</div><div class="catalog-editor-children">`);
        for (const chapter of book.chapters ?? []) {
          html.push(`<div class="catalog-editor-node"><strong>${escapeHtml(chapter.name)}</strong>${editorActionButtons('chapter', chapter.id)}</div><div class="catalog-editor-children">`);
          for (const section of chapter.sections ?? []) html.push(`<div class="catalog-editor-node">• ${escapeHtml(section.name)}${editorActionButtons('section', section.id)}</div>`);
          html.push('</div>');
        }
        html.push('</div>');
      }
    }
    tree.innerHTML = html.join('') || '<p class="fineprint">没有节点</p>';
  }
  function editorNodeName(kind, id) {
    if (catalogEditor.tab === 'knowledge') {
      const lib = (catalogEditor.knowledge?.libraries ?? []).find((entry) => entry.id === id);
      const group = (catalogEditor.knowledge?.groups ?? []).find((entry) => entry.id === id);
      const point = (catalogEditor.knowledge?.points ?? []).find((entry) => entry.id === id);
      return lib?.name ?? group?.name ?? point?.name ?? id;
    }
    for (const book of catalogEditor.catalog?.books ?? []) {
      if (book.id === id) return book.name;
      for (const chapter of book.chapters ?? []) {
        if (chapter.id === id) return chapter.name;
        const section = (chapter.sections ?? []).find((entry) => entry.id === id);
        if (section) return section.name;
      }
    }
    return id;
  }
  function editorAddChild(kind, id) {
    if (catalogEditor.tab === 'catalog') {
      const book = (catalogEditor.catalog.books ?? []).find((entry) => entry.id === id);
      if (kind === 'catalog-root' || !book) { catalogEditor.catalog.books.push({ id: `custom-b${Date.now()}`, name: '新教材', chapters: [] }); return; }
      if (kind === 'book') { book.chapters = book.chapters ?? []; book.chapters.push({ id: `custom-c${Date.now()}`, name: '新章节', sections: [] }); return; }
      for (const b of catalogEditor.catalog.books) for (const chapter of b.chapters ?? []) if (chapter.id === id) { chapter.sections = chapter.sections ?? []; chapter.sections.push({ id: `custom-s${Date.now()}`, name: '新小节' }); return; }
      return;
    }
    const target = (catalogEditor.knowledge.groups ?? []).find((entry) => entry.id === id);
    if (target) {
      const parentPath = target.path ?? [target.name];
      catalogEditor.knowledge.points.push({ id: `custom-p${Date.now()}`, name: '新知识点', path: parentPath, library: target.library, level: 2 });
    } else {
      catalogEditor.knowledge.groups.push({ id: `custom-g${Date.now()}`, name: '新分组', path: ['新分组'], level: 1, library: 'points' });
    }
  }
  async function saveCatalogEditor() {
    if (catalogEditor.busy) return;
    catalogEditor.busy = true; setText('catalog-editor-state','保存中…');
    try {
      if (catalogEditor.tab === 'catalog') {
        const result = await apiJson(`${API_PREFIX}/catalog/save`, { method: 'POST', body: { track: '高考', name: '人教版高中物理目录', books: catalogEditor.catalog.books } });
        if (result.ok !== true) throw new Error(result.message || '保存失败');
      } else {
        for (const library of catalogEditor.knowledge.libraries) {
          const result = await apiJson(`${API_PREFIX}/knowledge/save`, { method: 'POST', body: {
            library: library.id,
            groups: catalogEditor.knowledge.groups.filter((group) => group.library === library.id),
            points: catalogEditor.knowledge.points.filter((point) => point.library === library.id)
          } });
          if (result.ok !== true) throw new Error(result.message || '保存失败');
        }
      }
      setText('catalog-editor-state','已保存');
      showToast('目录树已保存');
      await loadFilterTrees();
    } catch (error) { setText('catalog-editor-state', `保存失败：${error?.message ?? error}`); }
    finally { catalogEditor.busy = false; }
  }
  function bindCatalogEditorEvents() {
    $('#catalog-editor-close')?.addEventListener('click', closeCatalogEditor);
    $('#catalog-editor-cancel')?.addEventListener('click', closeCatalogEditor);
    $('#catalog-editor-save')?.addEventListener('click', () => { void saveCatalogEditor(); });
    $('#catalog-editor-tabs')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-catalog-editor-tab]'); if (!button) return;
      catalogEditor.tab = button.dataset.catalogEditorTab === 'catalog' ? 'catalog' : 'knowledge';
      $$('#catalog-editor-tabs button').forEach((entry) => entry.classList.toggle('is-active', entry === button));
      renderCatalogEditor();
    });
    $('#catalog-editor-add')?.addEventListener('click', () => {
      if (catalogEditor.tab === 'catalog') { catalogEditor.catalog.books.push({ id: `custom-b${Date.now()}`, name: '新教材', chapters: [] }); renderCatalogEditor(); }
      else { catalogEditor.knowledge.groups.push({ id: `custom-g${Date.now()}`, name: '新分组', path: ['新分组'], level: 1, library: 'points' }); renderCatalogEditor(); }
    });
    $('#catalog-editor-tree')?.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-editor-action]'); if (!button) return;
      const kind = button.dataset.editorKind; const id = button.dataset.editorId; const action = button.dataset.editorAction;
      if (action === 'add') { editorAddChild(kind, id); renderCatalogEditor(); return; }
      if (action === 'rename') {
        const name = await askText({ title: '重命名', value: editorNodeName(kind, id) });
        if (name === null || name.trim() === '') return;
        if (catalogEditor.tab === 'catalog') {
          for (const book of catalogEditor.catalog.books) { if (book.id === id) book.name = name.trim(); for (const chapter of book.chapters ?? []) { if (chapter.id === id) chapter.name = name.trim(); for (const section of chapter.sections ?? []) if (section.id === id) section.name = name.trim(); } }
        } else {
          const lib = catalogEditor.knowledge.libraries.find((entry) => entry.id === id); if (lib) lib.name = name.trim();
          for (const group of catalogEditor.knowledge.groups) if (group.id === id) group.name = name.trim();
          for (const point of catalogEditor.knowledge.points) if (point.id === id) point.name = name.trim();
        }
        renderCatalogEditor(); return;
      }
      if (action === 'delete' && window.confirm('删除这个节点？')) {
        if (catalogEditor.tab === 'catalog') {
          for (const book of catalogEditor.catalog.books) { book.chapters = (book.chapters ?? []).filter((chapter) => chapter.id !== id); for (const chapter of book.chapters) chapter.sections = (chapter.sections ?? []).filter((section) => section.id !== id); }
          catalogEditor.catalog.books = catalogEditor.catalog.books.filter((book) => book.id !== id);
        } else {
          catalogEditor.knowledge.groups = catalogEditor.knowledge.groups.filter((group) => group.id !== id);
          catalogEditor.knowledge.points = catalogEditor.knowledge.points.filter((point) => point.id !== id);
        }
        renderCatalogEditor();
      }
    });
  }

  function openJobs() {
    const modal = $('#jobs-modal'); if (!modal) return;
    openDialogNode(modal);
    if (!jobsState.loaded || jobsState.all.length === 0) setJobsStatus('读取中…');
    void refreshJobs(true);
    if (!jobsState.scrollBound) { jobsState.scrollBound = true; $('#jobs-list')?.addEventListener('scroll', () => { jobsState.scrollingUntil = Date.now() + 320; }, { passive: true }); }
    armJobsPoll();
  }
  function closeJobs() {
    closeDialogNode($('#jobs-modal'));
    clearJobsRuntime();
  }


  const quickTool = { mode: '', file: null, data: '', docxJob: null, analysisJob: null, ocrJob: null, ocrData: '' };

  function quickToolSetText(id, text) {
    if (window.ToolUI?.status) { window.ToolUI.status(id, text); return; }
    const node = $(id);
    if (node) node.textContent = text;
  }

  function quickToolGallery(id, images) {
    const holder = $(id);
    if (!holder) return;
    holder.replaceChildren();
    for (const image of images ?? []) {
      const figure = document.createElement('figure');
      const link = document.createElement('a');
      link.href = image.data;
      link.download = image.file || 'image.png';
      const img = document.createElement('img');
      img.src = image.data;
      img.alt = image.file || '';
      link.appendChild(img);
      const caption = document.createElement('figcaption');
      caption.textContent = [image.file, image.widthCm ? `${image.widthCm} cm` : ''].filter(Boolean).join(' · ');
      if (image.snippet) {
        const copy = document.createElement('button');
        copy.className = 'btn btn--ghost btn--sm';
        copy.type = 'button';
        copy.textContent = '复制片段';
        copy.addEventListener('click', () => { copyTextToClipboard(image.snippet, '片段'); });
        caption.appendChild(copy);
      }
      figure.append(link, caption);
      holder.appendChild(figure);
    }
  }

  function openPdf2Img() {
    const modal = $('#pdf2img-modal');
    if (!modal) return;
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
    else modal.setAttribute('open', '');
    const frame = $('#pdf2img-frame');
    if (frame && !frame.src) frame.src = './pdf2img.html?embed=1';
    if (modal.dataset.closeBound !== '1') {
      modal.dataset.closeBound = '1';
      modal.querySelector('[data-pdf2img-close]')?.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); closePdf2Img(); });
      modal.addEventListener('cancel', (event) => { event.preventDefault(); closePdf2Img(); });
      modal.addEventListener('click', (event) => { if (event.target === modal) closePdf2Img(); });
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'dagua:pdf-task') return;
    const status = data.status === 'running' ? `${Math.round((data.progress ?? 0) * 100)}% · ${data.detail || data.label}` : data.status === 'done' ? '已完成' : data.status;
    quickToolSetText('#pdf2img-task-state', status);
    void refreshJobs();
  });

  function closePdf2Img() {
    const modal = $('#pdf2img-modal');
    if (modal) {
      if (typeof modal.close === 'function' && modal.open) modal.close();
      modal.hidden = true;
    }
  }

  function openQuickTool(mode) {
    const modal = $('#quick-tool-modal');
    if (!modal) return;
    quickTool.mode = mode;
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
    const quick = TOOL_REGISTRY.find((tool) => tool.id === `quick:${mode}`);
    const titles = {}; if (quick) titles[mode] = [quick.label, quick.subtitle];
    const [title, subtitle] = titles[mode] ?? ['工具', '工具箱'];
    quickToolSetText('#quick-tool-title', title);
    quickToolSetText('#quick-tool-subtitle', subtitle);
    const model = { format: '本地 Ollama · qwen3:1.7b', ocr: '本地 Ollama · glm-ocr:latest' }[mode] ?? '';
    const modelNode = $('#quick-tool-model');
    if (modelNode) { modelNode.textContent = model; modelNode.hidden = model === ''; }
    $$('[data-quick-section]').forEach((section) => { section.hidden = section.dataset.quickSection !== mode; });
    modal.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
    else modal.setAttribute('open', '');
    modal.style.zIndex = '2147483647';
    if (mode === 'ocr') void quickOcrModelStatus();
  }

  function closeQuickTool() {
    const modal = $('#quick-tool-modal');
    if (modal) {
      if (typeof modal.close === 'function' && modal.open) modal.close();
      modal.hidden = true;
    }
  }

  function readFileData(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  async function waitToolboxJob(id, allowWaiting = false) {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(id)}`);
      if (result.ok !== true) throw new Error(result.error || '任务读取失败');
      if (result.job.status === 'done') return result.job;
      if (allowWaiting && result.job.status === 'waiting-user') return result.job;
      if (['failed', 'cancelled'].includes(result.job.status)) throw new Error(result.job.error || '任务失败');
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
    throw new Error('任务超时');
  }

  function renderOcrPreview() {
    const card = $('#quick-ocr-preview-card');
    const text = String($('#quick-ocr-output')?.value ?? '').trim();
    if (!card) return;
    card.classList.add('q-card-body');
    if (!text) { card.innerHTML = '<p class="ocr-preview-empty">识别结果会实时渲染在这里。</p>'; return; }
    // 与题库题卡共用同一个 Markdown/KaTeX 渲染组件和 .q-card-body 字体。
    card.innerHTML = renderMarkdownBlocks(text);
  }

  async function quickOcrCompress(file) {
    if (!file) return;
    const source = await readFileData(file);
    const image = await new Promise((resolve, reject) => {
      const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('图片格式不支持')); img.src = source;
    });
    const max = Number($('#quick-ocr-max')?.value || 1600);
    const scale = Math.min(1, max / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    quickTool.ocrData = scale < 1 ? canvas.toDataURL('image/png') : source;
    quickTool.ocrJob = null;
    const img = $('#quick-ocr-preview'); if (img) { img.src = quickTool.ocrData; img.hidden = false; }
    const empty = $('#quick-ocr-empty'); if (empty) empty.hidden = true;
    const compress = $('#quick-ocr-compress'); if (compress) compress.textContent = `${image.width}×${image.height} → ${canvas.width}×${canvas.height}`;
    const run = $('#quick-ocr-run'); if (run) run.disabled = false;
    const out = $('#quick-ocr-output'); if (out) out.value = '';
    renderOcrPreview();
    quickToolSetText('#quick-ocr-state', '待识别');
  }

  async function quickOcrModelStatus() {
    try {
      const result = await apiJson(`${API_V2}/ollama/status`);
      const loaded = Array.isArray(result.loaded) ? result.loaded : [];
      const hit = loaded.find((item) => /glm-ocr/i.test(item.name ?? ''));
      quickToolSetText('#quick-ocr-model-state', hit ? '识别模型已载入' : '识别模型未载入');
    } catch { quickToolSetText('#quick-ocr-model-state', 'Ollama 状态未知'); }
  }

  function quickOcrSetBusy(busy) {
    const button = $('#quick-ocr-run'); if (button) button.disabled = busy || !quickTool.ocrData;
  }

  function quickApplyOcrDone(job) {
    if (job?.id) quickTool.ocrJob = job;
    const text = job?.result?.text ?? '';
    const out = $('#quick-ocr-output'); if (out) out.value = text;
    renderOcrPreview();
    quickToolSetText('#quick-ocr-state', `完成 · ${text.length} 字`);
    quickToolSetText('#quick-ocr-job', `任务：${job?.id ?? ''} · 自动保存`);
    quickOcrSetBusy(false);
  }

  function quickViewOcrResult(task) {
    openQuickTool('ocr');
    quickTool.ocrJob = task.job || { id: task.id };
    const text = String(task.job?.result?.text ?? task.context?.text ?? '');
    const out = $('#quick-ocr-output'); if (out) out.value = text;
    renderOcrPreview();
    quickToolSetText('#quick-ocr-state', `任务 ${task.id} · 已完成`);
    quickToolSetText('#quick-ocr-job', `任务：${task.id} · 自动保存`);
    quickOcrSetBusy(false);
  }

  async function quickOcrRecognize() {
    if (!quickTool.ocrData) return;
    const running = JOB.findActive('quick-ocr');
    if (running) { JOB.openTaskKey(running.key); return; }
    const filename = quickTool.file?.name ?? 'screenshot.png';
    const button = $('#quick-ocr-run'); if (button) button.disabled = true;
    quickToolSetText('#quick-ocr-state', '识别中…');
    const handle = JOB.begin({
      source: 'quick-ocr',
      title: `截图 OCR · ${filename}`,
      kind: 'AI 识别',
      context: { name: filename },
      autoClose: true,
      onProgress(job) {
        quickTool.ocrJob = { ...(quickTool.ocrJob || {}), ...job };
        const percent = Number(job?.percent ?? job?.progress?.percent ?? 0) || 0;
        quickToolSetText('#quick-ocr-state', `${job?.stage || '识别中'}${percent ? ` · ${Math.round(percent)}%` : ''}`);
        quickToolSetText('#quick-ocr-job', `任务：${job.id} · 后台运行中`);
      },
      onDone(job) { quickApplyOcrDone(job); },
      onFail(job, task) {
        quickTool.ocrJob = null;
        quickToolSetText('#quick-ocr-state', `失败：${task?.error || job?.error || 'OCR 识别失败'}`);
        quickOcrSetBusy(false);
      },
      onCancelled() {
        quickTool.ocrJob = null;
        quickToolSetText('#quick-ocr-state', '已取消识别');
        quickOcrSetBusy(false);
      },
      viewResult(task) { quickViewOcrResult(task); }
    });
    try {
      const job = quickTool.ocrJob;
      if (!job?.id) {
        const created = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: { toolId: 'ocr', title: `截图 OCR · ${filename}`, name: filename, data: quickTool.ocrData } });
        if (created.ok !== true) throw new Error(created.error || '创建 OCR 任务失败');
        quickTool.ocrJob = created.job;
        handle.attach(created.job);
      } else {
        const rerun = await apiJson(`${API_V2}/jobs/${encodeURIComponent(job.id)}/actions/ocr-run`, { method: 'POST', body: { data: quickTool.ocrData } });
        if (rerun.ok !== true) throw new Error(rerun.error || '启动 OCR 识别失败');
        // ocr-run 返回的是运行前的旧任务快照，用运行中状态挂接，后续以统一轮询结果为准
        handle.attach({ id: job.id, status: 'running', stage: '识别中', progress: { percent: 20, stage: '识别中' } });
      }
    } catch (error) {
      handle.fail(error);
      quickTool.ocrJob = null;
      quickToolSetText('#quick-ocr-state', `失败：${error?.message ?? error}`);
      quickOcrSetBusy(false);
    }
  }

  function quickApplyOcrFormatDone(job) {
    if (job?.result?.text !== undefined) {
      const out = $('#quick-ocr-output'); if (out) out.value = job.result.text ?? '';
      renderOcrPreview();
    }
    if (job?.id) quickTool.ocrJob = { ...(quickTool.ocrJob || {}), ...job };
    quickToolSetText('#quick-ocr-state', job?.result?.verdict === 'ok' ? '清洗完成 · 内容一致' : '清洗完成 · 需核对');
  }

  function quickViewOcrFormatResult(task) {
    openQuickTool('ocr');
    const text = String(task.job?.result?.text ?? task.context?.text ?? '');
    const out = $('#quick-ocr-output'); if (out) out.value = text;
    renderOcrPreview();
    quickToolSetText('#quick-ocr-state', `格式清洗完成 · ${task.id}`);
    quickToolSetText('#quick-ocr-job', `任务：${task.id} · 自动保存`);
    quickOcrSetBusy(false);
  }

  async function quickOcrFormat() {
    const text = String($('#quick-ocr-output')?.value ?? '').trim();
    if (!text || !quickTool.ocrJob?.id) return;
    const ocrJobId = quickTool.ocrJob.id;
    const running = JOB.findActive('quick-ocr-format', (task) => task.context?.ocrJobId === ocrJobId);
    if (running) { JOB.openTaskKey(running.key); return; }
    quickToolSetText('#quick-ocr-state', '格式清洗中…');
    const handle = JOB.begin({
      source: 'quick-ocr-format',
      title: '格式清洗',
      kind: 'AI 清洗',
      context: { name: quickTool.file?.name || '截图 OCR', ocrJobId },
      autoClose: true,
      onProgress(job) {
        const percent = Number(job?.percent ?? job?.progress?.percent ?? 0) || 0;
        quickToolSetText('#quick-ocr-state', `${job?.stage || '格式清洗中'}${percent ? ` · ${Math.round(percent)}%` : ''}`);
      },
      onDone(job) { quickApplyOcrFormatDone(job); },
      onFail(job, task) { quickToolSetText('#quick-ocr-state', `失败：${task?.error || job?.error || '格式清洗失败'}`); },
      onCancelled() { quickToolSetText('#quick-ocr-state', '已取消格式清洗'); },
      viewResult(task) { quickViewOcrFormatResult(task); }
    });
    try {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(ocrJobId)}/actions/format`, { method: 'POST', body: { text } });
      if (result.ok !== true) throw new Error(result.error || '格式清洗失败');
      if (!result.job?.id) throw new Error('格式清洗任务未返回');
      handle.attach(result.job);
    } catch (error) {
      handle.fail(error);
      quickToolSetText('#quick-ocr-state', `失败：${error?.message ?? error}`);
    }
  }

  async function quickOcrSave() {
    if (!quickTool.ocrJob) return;
    const text = String($('#quick-ocr-output')?.value ?? '');
    try {
      const result = await apiJson(`${API_V2}/jobs/${encodeURIComponent(quickTool.ocrJob.id)}/actions/ocr-result`, { method: 'POST', body: { text } });
      if (result.ok === true) quickTool.ocrJob = result.job;
    } catch { /* 保留编辑状态 */ }
  }

  async function quickOcrRun() {
    await quickOcrRecognize();
  }

  async function quickImageAnalyze() {
    if (!quickTool.file) return;
    const button = $('#quick-image-analyze'); if (button) button.disabled = true;
    quickToolSetText('#quick-image-state', '分析中…');
    try {
      const data = await readFileData(quickTool.file);
      const created = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: {
        toolId: 'image-analyze', title: `图片分析 · ${quickTool.file.name}`, name: quickTool.file.name, data,
        options: { deskew: Boolean($('#quick-image-deskew')?.checked) }
      } });
      if (created.ok !== true) throw new Error(created.error || '创建分析任务失败');
      const job = await waitToolboxJob(created.job.id, true);
      quickTool.analysisJob = job;
      const overlay = job.outputUrls?.overlay;
      const img = $('#quick-image-overlay'); if (img && overlay) img.src = overlay;
      const analysis = job.analysis ?? job.result?.analysis ?? {};
      const figures = analysis.figures ?? [];
      const summary = $('#quick-image-summary');
      if (summary) summary.textContent = `倾斜 ${analysis.rotation?.applied_deg ?? analysis.rotation?.detected_deg ?? 0}° · 正文宽 ${Math.round(analysis.text?.max_width ?? 0)}px · 题图 ${figures.length} 处`;
      const panel = $('#quick-image-analysis'); if (panel) panel.hidden = false;
      const scope = $('#quick-image-scope');
      if (scope) scope.innerHTML = '<option value="full">整图</option>' + figures.map((figure, index) => `<option value="figure:${index}">题图 ${index + 1}</option>`).join('');
      const run = $('#quick-image-run'); if (run) run.disabled = false;
      quickToolSetText('#quick-image-state', `分析完成 · ${job.id}`);
    } catch (error) { quickToolSetText('#quick-image-state', `失败：${error?.message ?? error}`); }
    finally { if (button) button.disabled = !quickTool.file; }
  }

  async function quickImageRun() {
    if (!quickTool.analysisJob) { quickToolSetText('#quick-image-state', '先分析版面'); return; }
    const button = $('#quick-image-run'); if (button) button.disabled = true;
    quickToolSetText('#quick-image-state', '处理中…');
    try {
      const scopeValue = $('#quick-image-scope')?.value ?? 'full';
      const figureIndex = scopeValue.startsWith('figure:') ? Number(scopeValue.split(':')[1]) : 0;
      const bg = $('#quick-image-bg')?.value ?? 'none';
      const widthMode = $('#quick-image-width-mode')?.value ?? 'auto';
      const created = await apiJson(`${API_V2}/jobs/${encodeURIComponent(quickTool.analysisJob.id)}/actions/prep`, { method: 'POST', body: {
        options: {
          sourceJobId: quickTool.analysisJob.id,
          scope: scopeValue.startsWith('figure:') ? 'figure' : 'full',
          figureIndex, removeBackground: bg !== 'none', bgFlood: bg === 'flood',
          trim: Boolean($('#quick-image-trim')?.checked),
          padding: Number($('#quick-image-padding')?.value || 0),
          trimTolerance: 30, bgTolerance: Number($('#quick-image-tolerance')?.value || 50),
          widthCm: widthMode === 'cm' ? Number($('#quick-image-width')?.value || 0) : 0,
          dpi: 120, align: $('#quick-image-align')?.value ?? 'center'
        }
      } });
      if (created.ok !== true) throw new Error(created.error || '创建预处理任务失败');
      const job = await waitToolboxJob(quickTool.analysisJob.id);
      const image = job.images?.[0] ?? job.result?.image;
      if (image) quickToolGallery('#quick-image-gallery', [{ file: image.file, data: image.url, widthCm: image.width_cm }]);
      quickToolSetText('#quick-image-state', `完成 · ${job.id}`);
      quickToolSetText('#quick-image-job', image?.snippet ? `LaTeX: ${image.snippet}` : `任务：${job.id}`);
    } catch (error) { quickToolSetText('#quick-image-state', `失败：${error?.message ?? error}`); }
    finally { if (button) button.disabled = false; }
  }

  async function quickDocxRun() {
    if (!quickTool.file) return;
    const button = $('#quick-docx-run');
    if (button) button.disabled = true;
    quickToolSetText('#quick-docx-state', '上传并解析…');
    try {
      const data = await readFileData(quickTool.file);
      const created = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: {
        toolId: 'docx-images', title: `docx 提图 · ${quickTool.file.name}`, name: quickTool.file.name, data,
        options: {
          align: $('#quick-docx-align')?.value ?? 'center',
          minWidth: Number($('#quick-docx-min')?.value || 0.2),
          includeHeaderFooter: Boolean($('#quick-docx-header')?.checked),
          includeVector: Boolean($('#quick-docx-vector')?.checked)
        }
      } });
      if (created.ok !== true) throw new Error(created.error || '创建提图任务失败');
      const job = await waitToolboxJob(created.job.id);
      quickTool.docxJob = job;
      const images = job.result?.images ?? [];
      quickToolGallery('#quick-docx-gallery', images.map((image) => ({ ...image, data: image.url })));
      quickToolSetText('#quick-docx-state', `完成 · ${images.length} 张`);
      quickToolSetText('#quick-docx-job', job.result?.counts ? `候选 ${job.result.counts.candidates ?? 0} · 保留 ${job.result.counts.kept ?? 0} · 跳过 ${job.result.counts.skipped ?? 0}` : '');
      const preview = $('#quick-docx-preview'); if (preview) preview.disabled = !job.outputUrls?.preview;
      const zip = $('#quick-docx-zip'); if (zip) zip.disabled = job.status !== 'done';
    } catch (error) {
      quickToolSetText('#quick-docx-state', `失败：${error?.message ?? error}`);
    } finally {
      if (button) button.disabled = !quickTool.file;
    }
  }


  async function quickPdfRun() {
    if (!quickTool.file) return;
    const button = $('#quick-pdf-run');
    if (button) button.disabled = true;
    quickToolSetText('#quick-pdf-state', '正在渲染…');
    try {
      const data = await readFileData(quickTool.file);
      const result = await apiJson(`${API_V2}/tools/pdf-images`, { method: 'POST', body: { name: quickTool.file.name, data, dpi: Number($('#quick-pdf-dpi')?.value || 200) } });
      if (result.ok !== true) throw new Error(result.error || '渲染失败');
      quickToolGallery('#quick-pdf-gallery', result.images);
      quickToolSetText('#quick-pdf-state', `完成 · ${result.images?.length ?? 0} 页`);
    } catch (error) {
      quickToolSetText('#quick-pdf-state', `失败：${error?.message ?? error}`);
    } finally {
      if (button) button.disabled = !quickTool.file;
    }
  }

  function quickColumnsRun() {
    const parts = String($('#quick-columns-input')?.value ?? '').split(/\n\s*\n/).filter((part) => part.trim());
    if (parts.length < 2) { $('#quick-columns-output').value = ''; return; }
    const ratio = String($('#quick-columns-ratio')?.value ?? '2:1').split(':').map(Number);
    const total = ratio[0] + ratio[1];
    const left = ((ratio[0] / total) - 0.01).toFixed(2);
    const right = ((ratio[1] / total) - 0.01).toFixed(2);
    const code = `\\begin{minipage}[t]{${left}\\linewidth}\\vspace{0pt}\n    ${parts[0].split('\n').join('\n    ')}\n\\end{minipage}\\hfill\\begin{minipage}[t]{${right}\\linewidth}\\vspace{0pt}\n    ${parts[1].split('\n').join('\n    ')}\n\\end{minipage}`;
    $('#quick-columns-output').value = code;
  }

  function quickApplyFormatDone(job) {
    const out = $('#quick-format-output'); if (out) out.value = job?.result?.text ?? '';
    const problems = $('#quick-format-problems');
    if (problems) { problems.replaceChildren(); for (const issue of job?.result?.problems ?? []) { const row = document.createElement('div'); row.className = 'is-bad'; row.textContent = `• ${issue}`; problems.appendChild(row); } }
    quickToolSetText('#quick-format-state', job?.result?.verdict === 'ok' ? `完成 · ${job?.id ?? ''}` : `需核对：${job?.result?.reason ?? ''}`);
  }

  function quickViewFormatResult(task) {
    openQuickTool('format');
    const job = task.job || {};
    const out = $('#quick-format-output'); if (out) out.value = job.result?.text ?? '';
    const input = $('#quick-format-input'); if (input && !input.value && job.result?.text) input.value = job.result.text;
    const problems = $('#quick-format-problems');
    if (problems) { problems.replaceChildren(); for (const issue of job.result?.problems ?? []) { const row = document.createElement('div'); row.className = 'is-bad'; row.textContent = `• ${issue}`; problems.appendChild(row); } }
    quickToolSetText('#quick-format-state', job.result?.verdict === 'ok' ? `完成 · ${task.id}` : `需核对：${job.result?.reason ?? ''}`);
  }

  async function quickFormatRun() {
    const text = String($('#quick-format-input')?.value ?? '').trim();
    if (!text) return;
    const running = JOB.findActive('quick-format');
    if (running) { JOB.openTaskKey(running.key); return; }
    quickToolSetText('#quick-format-state', '整理中…');
    const handle = JOB.begin({
      source: 'quick-format',
      title: '格式清洗',
      kind: 'AI 清洗',
      context: { name: '格式清洗' },
      autoClose: true,
      onProgress(job) {
        const percent = Number(job?.percent ?? job?.progress?.percent ?? 0) || 0;
        quickToolSetText('#quick-format-state', `${job?.stage || '整理中'}${percent ? ` · ${Math.round(percent)}%` : ''}`);
      },
      onDone(job) { quickApplyFormatDone(job); },
      onFail(job, task) { quickToolSetText('#quick-format-state', `失败：${task?.error || job?.error || '格式清洗失败'}`); },
      onCancelled() { quickToolSetText('#quick-format-state', '已取消格式清洗'); },
      viewResult(task) { quickViewFormatResult(task); }
    });
    try {
      const created = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: { toolId: 'format', title: '格式清洗', text } });
      if (created.ok !== true) throw new Error(created.error || '创建任务失败');
      handle.attach(created.job);
    } catch (error) {
      handle.fail(error);
      quickToolSetText('#quick-format-state', `失败：${error?.message ?? error}`);
    }
  }

  function updateBankFilterSummaries() {
    const summary = (key, values) => {
      const node = document.querySelector(`[data-filter-summary="${key}"]`);
      if (!node) return;
      const list = [...(values ?? [])];
      node.textContent = list.length === 0 ? '全部' : list.length === 1 ? list[0] : `已选 ${list.length}`;
    };
    for (const key of ['track', 'stage', 'kind', 'review']) summary(key, state.filters[key]);
    const type = state.filters.type === 'all' ? [] : [state.filters.type];
    summary('type', type);
  }

  function closeBankFilterDrops(except = null) {
    $$('.filter-drop.is-open').forEach((drop) => {
      if (drop === except) return;
      drop.classList.remove('is-open');
      const panel = drop.querySelector('.filter-drop-panel'); if (panel) panel.hidden = true;
      const trigger = drop.querySelector('[data-filter-trigger]'); if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
  }

  function bindBankFilterDrops() {
    const menus = $('#bank-filter-menus');
    if (!menus) return;
    menus.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-filter-trigger]');
      if (trigger) {
        event.preventDefault();
        event.stopPropagation();
        const drop = trigger.closest('.filter-drop');
        const panel = drop?.querySelector('.filter-drop-panel');
        const open = !drop?.classList.contains('is-open');
        closeBankFilterDrops(drop);
        drop?.classList.toggle('is-open', open);
        if (panel) panel.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        return;
      }
      const clear = event.target.closest('[data-filter-clear]');
      if (clear) {
        event.preventDefault();
        event.stopPropagation();
        const key = clear.dataset.filterClear;
        if (key === 'type') state.filters.type = 'all';
        else if (state.filters[key] instanceof Set) state.filters[key].clear();
        state.bank.page = 1;
        updateBankFilterSummaries();
        closeBankFilterDrops();
        loadBank();
      }
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('#bank-filter-menus')) closeBankFilterDrops();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeBankFilterDrops();
    });
  }

  function renderTypeButtons(facets) {
    const holder = $('#bank-type');
    if (!holder) return;
    const types = Array.isArray(facets?.type) ? facets.type : [];
    const options = [{ value: 'all', label: '全部' }, ...types.map((entry) => ({ value: entry.value, label: entry.value }))];
    holder.innerHTML = options.map((option) => `<button class="${state.filters.type === option.value ? 'is-active' : ''}" type="button" data-type="${escapeHtml(option.value)}">${escapeHtml(option.label)}</button>`).join('');
    updateBankFilterSummaries();
  }

  function filterOption(name, value, label, count, title, checked) {
    return `<label class="filter-check" title="${escapeHtml(title)}"><input type="checkbox" name="${name}" value="${escapeHtml(value)}"${checked ? ' checked' : ''}><span class="box"></span><span class="filter-label">${escapeHtml(label)}</span><em>${formatNumber(count)}</em></label>`;
  }

  function renderFilterFacets(facets) {
    const trackHolder = $('#filter-track');
    if (trackHolder) {
      const track = Array.isArray(facets?.track) ? facets.track : [];
      trackHolder.innerHTML = track.length === 0
        ? '<p class="filter-empty">暂无轨道</p>'
        : track.map((entry) => filterOption('track', entry.value, entry.value, entry.count, `轨道：${entry.value}`, state.filters.track.has(entry.value))).join('');
    }

    const stageHolder = $('#filter-stage');
    if (stageHolder) {
      const selectedTracks = [...state.filters.track];
      const allowed = selectedTracks.length > 0
        ? [...new Set(selectedTracks.flatMap((track) => INTAKE_STAGES[track] ?? []))]
        : null;
      const facetMap = new Map((Array.isArray(facets?.stage) ? facets.stage : []).map((entry) => [entry.value, Number(entry.count) || 0]));
      // 有轨道时按元数据规则给完整阶段，不用“当前题库里恰好有数据”的阶段反向决定下拉
      const stage = allowed === null
        ? [...facetMap].map(([value, count]) => ({ value, count }))
        : allowed.map((value) => ({ value, count: facetMap.get(value) ?? 0 }));
      stageHolder.innerHTML = stage.length === 0
        ? '<p class="filter-empty">该轨道暂无阶段</p>'
        : stage.map((entry) => filterOption('stage', entry.value, entry.value, entry.count, entry.value, state.filters.stage.has(entry.value))).join('');
    }

    const kindHolder = $('#filter-kind');
    if (kindHolder) {
      const kind = Array.isArray(facets?.kind) ? facets.kind : [];
      kindHolder.innerHTML = kind.length === 0
        ? '<p class="filter-empty">暂无种类</p>'
        : kind.map((entry) => filterOption('kind', entry.value, entry.value, entry.count, entry.value, state.filters.kind.has(entry.value))).join('');
    }

    const reviewHolder = $('#filter-review');
    if (reviewHolder) {
      const review = Array.isArray(facets?.review) ? facets.review : [];
      reviewHolder.innerHTML = review.length === 0
        ? '<p class="filter-empty">暂无复核</p>'
        : review.map((entry) => filterOption('review', entry.value, entry.value, entry.count, entry.value, state.filters.review.has(entry.value))).join('');
    }

    renderTypeButtons(facets);
  }

  function filterTreeNode(kind, id, label, level, count = null, options = {}) {
    const active =
      kind === 'knowledge' ? state.filters.knowledgeGroups.has(id) :
      kind === 'source' ? state.filters.sources.has(id) :
      kind === 'paper' ? state.filters.paperId === id :
      state.filters.catalog.has(id);
    const key = `${kind}:${id}`;
    const expanded = state.filterTreeExpanded.has(key);
    const toggle = options.expandable
      ? `<button class="tree-toggle${expanded ? ' is-expanded' : ''}" type="button" data-tree-toggle="${escapeHtml(key)}" aria-expanded="${expanded}" aria-label="${expanded ? '折叠' : '展开'}${escapeHtml(label)}">${expanded ? '▾' : '▸'}</button>`
      : '<span class="tree-toggle tree-toggle--empty" aria-hidden="true"></span>';
    return `<div class="filter-tree-row filter-tree-${options.leaf ? 'leaf' : 'group'}${active ? ' is-active' : ''}" data-tree-level="${level}">${toggle}<button class="filter-tree-label" type="button" data-tree-select="${escapeHtml(kind)}" data-tree-id="${escapeHtml(id)}" data-tree-label="${escapeHtml(label)}">${escapeHtml(label)}</button>${count === null ? '' : `<span class="filter-tree-count">${formatNumber(count)}</span>`}${options.actions ?? ''}</div>`;
  }

  function filterTreeTop(label, key, term) {
    const open = term !== '' || !state.filterTreeCollapsed.has(key);
    return `<div class="filter-tree-library filter-tree-top"><button class="tree-toggle${open ? ' is-expanded' : ''}" type="button" data-tree-top-toggle="${escapeHtml(key)}" aria-expanded="${open}" aria-label="${open ? '折叠' : '展开'}${escapeHtml(label)}">${open ? '▾' : '▸'}</button><button class="filter-tree-top-label" type="button" data-tree-top-toggle="${escapeHtml(key)}">${escapeHtml(label)}</button></div>`;
  }

  function knowledgeGroupHtml(label, groups, points, term) {
    const html = [];
    const byPath = new Map(groups.map((group) => [(group.path ?? []).join('\u0000'), group]));
    const childrenOf = (group) => groups.filter((candidate) => {
      const path = candidate.path ?? [];
      const parent = path.slice(0, -1).join('\u0000');
      return parent === (group.path ?? []).join('\u0000');
    });
    const pointsOf = (group) => points.filter((point) => (point.path ?? []).join('\u0000') === (group.path ?? []).join('\u0000'));
    const walk = (group, depth) => {
      const matches = term === '' || String(group.name).toLowerCase().includes(term) || pointsOf(group).some((point) => String(point.name).toLowerCase().includes(term));
      if (!matches) return;
      const key = `knowledge:${group.id}`;
      const expanded = term !== '' || state.filterTreeExpanded.has(key);
      html.push(filterTreeNode('knowledge', group.id, group.name, depth, null, { expandable: true, expanded }));
      if (!expanded) return;
      for (const child of childrenOf(group)) walk(child, depth + 1);
      for (const point of pointsOf(group)) {
        if (term !== '' && !String(point.name).toLowerCase().includes(term)) continue;
        html.push(filterTreeNode('knowledge', point.id, point.name, depth + 1, null, { leaf: true }));
      }
    };
    for (const group of groups.filter((entry) => (entry.path ?? []).length === 1)) walk(group, 1);
    return html;
  }

  /** 节点自身 + 全部后代，用于禁止把文件夹移进自己的子树。 */
  function paperDescendantIds(nodes, id) {
    const set = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of nodes) {
        if (node.parent && set.has(node.parent) && !set.has(node.id)) { set.add(node.id); changed = true; }
      }
    }
    return set;
  }

  /** 文件夹的完整路径，弹窗里区分同名文件夹。 */
  function paperFolderPath(nodes, folder) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const names = [];
    const guard = new Set();
    let cur = folder;
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      names.unshift(cur.name);
      cur = cur.parent ? byId.get(cur.parent) : null;
    }
    return names.join(' / ');
  }

  /** 轻量选择弹窗：按文件夹层级展开的分级列表选择目标；null = 取消，'' = 根目录。 */
  function askPaperTarget(nodes, movingId) {
    const banned = paperDescendantIds(nodes, movingId);
    const moving = movingId ? nodes.find((node) => node.id === movingId) : null;
    const selectedInit = moving ? (moving.parent ?? '') : '';
    const folders = nodes.filter((node) => node.type === 'folder' && !banned.has(node.id) && pb4FolderTargetable(node));
    const byParent = new Map();
    for (const folder of folders) {
      const parent = folder.parent ?? '';
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(folder);
    }
    const rows = [];
    const seen = new Set();
    const walk = (parentId, depth) => {
      for (const folder of byParent.get(parentId) ?? []) {
        if (seen.has(folder.id)) continue;
        seen.add(folder.id);
        rows.push({ folder, depth });
        walk(folder.id, depth + 1);
      }
    };
    walk('', 0);
    // 父级被排除或数据异常的孤立文件夹兜底为顶层，保证可选
    for (const folder of folders) {
      if (!seen.has(folder.id)) {
        seen.add(folder.id);
        rows.push({ folder, depth: 0 });
        walk(folder.id, 1);
      }
    }
    const paperCountOf = (folderId) => {
      const allowed = paperDescendantIds(nodes, folderId);
      return nodes.filter((node) => node.type === 'paper' && allowed.has(node.parent ?? '')).length;
    };
    const itemHtml = (id, name, depth, meta) => {
      const selected = (selectedInit ?? '') === id;
      const indent = Math.min(Math.max(depth, 0), 8);
      return `<button type="button" class="paper-move-item${selected ? ' is-selected' : ''}" data-move-target="${escapeHtml(id)}" role="radio" aria-checked="${selected}" style="--pg-move-depth:${indent}" title="${escapeHtml(name)}">
        <span class="paper-move-radio" aria-hidden="true"></span>
        <span class="paper-move-name">${escapeHtml(name)}</span>
        ${meta ? `<span class="paper-move-meta">${escapeHtml(meta)}</span>` : ''}
      </button>`;
    };
    const items = [
      ...(pb4FolderTargetable(null) ? [itemHtml('', '根目录（不放入文件夹）', 0, '')] : []),
      ...rows.map(({ folder, depth }) => itemHtml(folder.id, String(folder.name ?? ''), depth, `${paperCountOf(folder.id)} 套`))
    ].join('');
    const overlay = document.createElement('div');
    overlay.className = 'paper-move-overlay';
    overlay.dataset.moveTarget = selectedInit;
    overlay.innerHTML = `<div class="paper-move-dialog" role="dialog" aria-modal="true" aria-label="移动到文件夹">
      <div class="paper-move-title">移动到文件夹</div>
      <div class="paper-move-label">目标位置</div>
      <div class="paper-move-list" id="paper-move-list" role="radiogroup" aria-label="目标文件夹">${items}</div>
      <div class="paper-move-actions"><button type="button" data-move="cancel">取消</button><button type="button" class="is-primary" data-move="ok">确定</button></div>
    </div>`;
    document.body.appendChild(overlay);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      const onKey = (event) => { if (event.key === 'Escape') finish(null); };
      document.addEventListener('keydown', onKey);
      const list = overlay.querySelector('#paper-move-list');
      const select = (value) => {
        overlay.dataset.moveTarget = value;
        list?.querySelectorAll('.paper-move-item').forEach((item) => {
          const on = item.dataset.moveTarget === value;
          item.classList.toggle('is-selected', on);
          item.setAttribute('aria-checked', String(on));
        });
      };
      list?.addEventListener('click', (event) => {
        const item = event.target.closest('.paper-move-item');
        if (item) select(item.dataset.moveTarget ?? '');
      });
      list?.addEventListener('dblclick', (event) => {
        const item = event.target.closest('.paper-move-item');
        if (item) finish(item.dataset.moveTarget ?? '');
      });
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) { finish(null); return; }
        const button = event.target.closest('[data-move]');
        if (!button) return;
        if (button.dataset.move === 'cancel') { finish(null); return; }
        finish(overlay.dataset.moveTarget ?? '');
      });
      list?.querySelector('.is-selected')?.focus();
    });
  }

  function paperTreeHtml(nodes, parent, term, depth, stack = new Set()) {
    const html = [];
    for (const node of nodes) {
      if ((node.parent ?? null) !== parent || stack.has(node.id)) continue;
      const name = String(node.name ?? '');
      if (term !== '' && !name.toLowerCase().includes(term)) continue;
      // 展开 key 必须与 filterTreeNode() 生成的 data-tree-toggle 一致（folder 用 paperFolder:），否则折叠按钮只换箭头不换内容。
      const key = `${node.type === 'folder' ? 'paperFolder' : 'paper'}:${node.id}`;
      if (node.type === 'folder') {
        const expanded = term !== '' || state.filterTreeExpanded.has(key);
        const canWrite = pb4NodeWritable(node);
        const actions = canWrite
          ? `<span class="tree-actions"><button type="button" data-paper-action="rename" data-paper-id="${escapeHtml(node.id)}" title="重命名">✎</button><button type="button" data-paper-action="move" data-paper-id="${escapeHtml(node.id)}" title="移动到文件夹">⇥</button><button type="button" data-paper-action="delete" data-paper-id="${escapeHtml(node.id)}" title="删除文件夹">×</button></span>`
          : '';
        html.push(filterTreeNode('paperFolder', node.id, name, depth, null, { expandable: true, expanded, actions }));
        if (expanded) html.push(...paperTreeHtml(nodes, node.id, term, depth + 1, new Set([...stack, node.id])));
      } else {
        const canWritePaper = pb4NodeWritable(node);
        const check = canWritePaper ? `<input class="paper-check" type="checkbox" data-paper-check="${escapeHtml(node.id)}" ${state.paperChecked.has(node.id) ? 'checked' : ''} title="勾选以批量移动">` : '';
        const actions = canWritePaper
          ? `<span class="tree-actions">${check}<button type="button" data-paper-action="rename" data-paper-id="${escapeHtml(node.id)}" title="重命名">✎</button><button type="button" data-paper-action="move" data-paper-id="${escapeHtml(node.id)}" title="移动到文件夹">⇥</button><button type="button" data-paper-action="delete" data-paper-id="${escapeHtml(node.id)}" title="删除试卷">×</button></span>`
          : '';
        html.push(filterTreeNode('paper', node.id, name, depth, (node.ids ?? []).length, { leaf: true, actions }));
      }
    }
    return html;
  }

  /** 收集当前 tab 的全部顶层/内部折叠 key；只认 knowledge 与 catalog 两棵树。 */
  function collectTreeKeys(tab) {
    const topKeys = [];
    const innerKeys = [];
    if (tab === 'knowledge') {
      // 顶层 board key 在 renderFilterTree() 中硬编码为这三枚
      for (const board of ['一轮', '二轮', 'competition']) topKeys.push(`knowledge:board:${board}`);
      for (const group of state.filterTrees.knowledge?.groups ?? []) innerKeys.push(`knowledge:${group.id}`);
    } else if (tab === 'catalog') {
      for (const book of state.filterTrees.catalog?.books ?? []) {
        topKeys.push(`catalog:book:${book.id}`);
        for (const chapter of book.chapters ?? []) innerKeys.push(`catalog:${chapter.id}`);
      }
    }
    return { topKeys, innerKeys };
  }

  /** bulk 按钮可用态：数据未就绪或搜索中禁用（搜索态强制展开，折叠无意义）。 */
  function syncTreeBulkState() {
    const bar = document.querySelector('.filter-tree-bulk');
    if (!bar) return;
    const tab = state.filterTreeTab;
    const data = tab === 'knowledge' ? state.filterTrees.knowledge : state.filterTrees.catalog;
    const searching = !!state.filterTreeSearch.trim();
    const disabled = !['knowledge', 'catalog'].includes(tab) || !data || searching;
    for (const btn of bar.querySelectorAll('[data-tree-bulk]')) {
      btn.disabled = disabled;
      btn.title = searching ? '清空搜索后可用'
        : disabled ? '树数据读取中'
        : btn.dataset.treeBulk === 'collapse' ? '折叠当前树全部层级（不影响筛选）' : '展开当前树全部层级（不影响筛选）';
    }
  }

  function renderFilterTree() {
    syncTreeBulkState();
    const body = $('#filter-tree-body');
    const selected = $('#filter-tree-selected');
    if (!body) return;
    const term = state.filterTreeSearch.trim().toLowerCase();
    if (state.filterTreeTab === 'knowledge') {
      const data = state.filterTrees.knowledge;
      if (!data) { body.innerHTML = '<p class="filter-tree-empty">知识点树读取中…</p>'; return; }
      const html = [];
      const highGroups = (data.groups ?? []).filter((group) => group.library === 'points');
      const highPoints = (data.points ?? []).filter((point) => point.library === 'points');
      const competitionGroups = (data.groups ?? []).filter((group) => group.library === 'competition');
      const competitionPoints = (data.points ?? []).filter((point) => point.library === 'competition');
      for (const board of [{ key: '一轮', label: '一轮复习', prefix: 'R1' }, { key: '二轮', label: '二轮复习', prefix: 'R2' }]) {
        const points = highPoints.filter((point) => point.board === board.key);
        const groups = highGroups.filter((group) => String(group.id).startsWith(board.prefix) || points.some((point) => (point.path ?? []).includes(group.name)));
        if (points.length === 0 && groups.length === 0) continue;
        if (term !== '' && ![board.label, ...groups.map((g) => g.name), ...points.map((p) => p.name)].some((value) => String(value).toLowerCase().includes(term))) continue;
        html.push(filterTreeTop(board.label, `knowledge:board:${board.key}`, term));
        if (term !== '' || !state.filterTreeCollapsed.has(`knowledge:board:${board.key}`)) html.push(...knowledgeGroupHtml(board.label, groups, points, term));
      }
      if (competitionPoints.length > 0 || competitionGroups.length > 0) {
        if (term === '' || ['竞赛', ...competitionGroups.map((g) => g.name), ...competitionPoints.map((p) => p.name)].some((value) => String(value).toLowerCase().includes(term))) {
          html.push(filterTreeTop('竞赛', 'knowledge:board:competition', term));
          if (term !== '' || !state.filterTreeCollapsed.has('knowledge:board:competition')) html.push(...knowledgeGroupHtml('竞赛', competitionGroups, competitionPoints, term));
        }
      }
      body.innerHTML = html.length > 0 ? html.join('') : '<p class="filter-tree-empty">没有匹配知识点</p>';
    } else if (state.filterTreeTab === 'sources') {
      const list = state.filterTrees.sources;
      if (!list) { body.innerHTML = '<p class="filter-tree-empty">来源读取中…</p>'; return; }
      const matched = list.filter((entry) => term === '' || String(entry.name).toLowerCase().includes(term));
      const html = [filterTreeTop(`全部来源（${list.length}）`, 'sources:root', term)];
      if (term !== '' || !state.filterTreeCollapsed.has('sources:root')) {
        for (const entry of matched) html.push(filterTreeNode('source', entry.name, entry.name, 1, entry.count, { leaf: true }));
      }
      body.innerHTML = matched.length > 0 ? html.join('') : '<p class="filter-tree-empty">没有匹配来源</p>';
    } else if (state.filterTreeTab === 'papers') {
      const data = state.filterTrees.papers;
      if (!data) { body.innerHTML = '<p class="filter-tree-empty">精品试卷读取中…</p>'; return; }
      const nodes = data.paperTree?.nodes ?? [];
      const fullTreeTools = !pb4Scoped() || pb4RoleName() === 'admin';
      const toolsHtml = [
        pb4FolderTargetable(null) ? '<button type="button" data-paper-action="new-folder">＋ 新建文件夹</button>' : '',
        `<button type="button" data-paper-action="save-cart">＋ 从试题栏建卷${pgCartBadgeHtml()}</button>`,
        fullTreeTools ? '<button type="button" data-paper-action="import">导入导出工程</button>' : '',
        fullTreeTools ? `<button type="button" data-paper-action="select-all-papers">勾选全部试卷</button><button type="button" data-paper-action="batch-move" id="paper-batch-move">⇥ 批量移动${state.paperChecked.size ? `（${state.paperChecked.size}）` : ''}</button>` : ''
      ].join('');
      const html = [`<div class="tree-tools">${toolsHtml}</div>`];
      html.push(...paperTreeHtml(nodes, null, term, 1));
      body.innerHTML = nodes.length > 0 || term !== '' ? html.join('') : html.join('') + '<p class="filter-tree-empty">还没有试卷，点上面按钮建一张，或导入现有导出工程</p>';
    } else {
      const data = state.filterTrees.catalog;
      if (!data) { body.innerHTML = '<p class="filter-tree-empty">章节目录读取中…</p>'; return; }
      const counts = data.counts ?? {};
      const html = [];
      for (const book of data.books ?? []) {
        if (term !== '' && ![book.name, ...(book.chapters ?? []).flatMap((c) => [c.name, ...(c.sections ?? []).map((s) => s.name)])].some((value) => String(value).toLowerCase().includes(term))) continue;
        html.push(filterTreeTop(book.name, `catalog:book:${book.id}`, term));
        if (term === '' && state.filterTreeCollapsed.has(`catalog:book:${book.id}`)) continue;
        for (const chapter of book.chapters ?? []) {
          const key = `catalog:${chapter.id}`;
          const expanded = term !== '' || state.filterTreeExpanded.has(key);
          if (term !== '' && ![chapter.name, ...(chapter.sections ?? []).map((section) => section.name)].some((value) => String(value).toLowerCase().includes(term))) continue;
          html.push(filterTreeNode('catalog', chapter.id, chapter.name, 1, counts[chapter.id], { expandable: true, expanded }));
          if (!expanded) continue;
          for (const section of chapter.sections ?? []) {
            if (term !== '' && !String(section.name).toLowerCase().includes(term)) continue;
            html.push(filterTreeNode('catalog', section.id, section.name, 2, counts[section.id], { leaf: true }));
          }
        }
      }
      if ((data.unmapped ?? 0) > 0 || term === '') html.push(filterTreeNode('catalog', '__unmapped__', '未归类', 0, data.unmapped ?? 0, { leaf: true }));
      body.innerHTML = html.length > 0 ? html.join('') : '<p class="filter-tree-empty">没有匹配章节</p>';
    }
    if (selected) {
      const items = [];
      const labels = new Map();
      for (const group of state.filterTrees.knowledge?.groups ?? []) labels.set(`knowledge:${group.id}`, group.name);
      for (const point of state.filterTrees.knowledge?.points ?? []) labels.set(`knowledge:${point.id}`, point.name);
      for (const book of state.filterTrees.catalog?.books ?? []) for (const chapter of book.chapters ?? []) {
        labels.set(`catalog:${chapter.id}`, chapter.name);
        for (const section of chapter.sections ?? []) labels.set(`catalog:${section.id}`, section.name);
      }
      labels.set('catalog:__unmapped__', '未归类');
      for (const node of state.filterTrees.papers?.paperTree?.nodes ?? []) labels.set(`paper:${node.id}`, node.name);
      for (const id of state.filters.catalog) items.push({ kind: 'catalog', id, label: labels.get(`catalog:${id}`) || id });
      for (const id of state.filters.knowledgeGroups) items.push({ kind: 'knowledge', id, label: labels.get(`knowledge:${id}`) || id });
      for (const id of state.filters.sources) items.push({ kind: 'source', id, label: id });
      if (state.filters.paperId) items.push({ kind: 'paper', id: state.filters.paperId, label: labels.get(`paper:${state.filters.paperId}`) || state.filters.paperId });
      selected.hidden = items.length === 0;
      selected.innerHTML = items.map((item) => `<span class="filter-tree-chip"><span>${escapeHtml(item.label)}</span><button type="button" data-tree-remove="${escapeHtml(item.kind)}" data-tree-id="${escapeHtml(item.id)}">×</button></span>`).join('');
    }
  }

  let papersStorePromise = null;
  /** 试卷库共享请求：筛选树与精品卷画廊同一时刻只发一次（评审 P3-02）。 */
  function fetchPapersStore() {
    if (!papersStorePromise) {
      papersStorePromise = apiJson(`${API_V2}/papers`).finally(() => { papersStorePromise = null; });
    }
    return papersStorePromise;
  }
  function setNavPapersCount(count) {
    const nav = $('#nav-papers-count');
    const value = Number(count);
    if (!nav || !Number.isFinite(value)) return;
    nav.textContent = String(value);
  }
  function syncPapersStores(data) {
    if (!data || data.ok !== true) return;
    state.filterTrees.papers = data;
    const nodes = Array.isArray(data.paperTree?.nodes) ? data.paperTree.nodes : [];
    state.paperGallery.nodes = nodes;
    state.paperGallery.stats = data.stats ?? state.paperGallery.stats;
    const count = Number.isFinite(Number(data.stats?.papers))
      ? Number(data.stats.papers)
      : nodes.filter((node) => node.type === 'paper').length;
    setNavPapersCount(count);
  }
  async function loadPapers() {
    try {
      const data = await fetchPapersStore();
      syncPapersStores(data);
    } catch { /* keep empty */ }
    renderFilterTree();
  }

  /** 试卷树节点操作：建文件夹 / 从试题栏建卷 / 导入导出工程 / 改名 / 移动到文件夹 / 删除。 */
  async function handlePaperAction(action, id = '') {
    if (state.paperBusy) { showToast('正在保存，请稍候'); return; }
    const nodes = state.filterTrees.papers?.paperTree?.nodes ?? [];
    const node = nodes.find((entry) => entry.id === id);
    const api = (path, options) => apiJson(`${API_V2}/papers${path}`, options);
    const refresh = async () => { await loadPapers(); void loadBank(); };

    if (action === 'new-folder') {
      // 与精品卷树统一：走文件夹弹窗（名称 + 封面色 + 备注），不再单字段 prompt（评审 P2-04）
      const draft = await pgFolderDialog(null, null);
      if (!draft) return;
      if (!draft.name) { showToast('文件夹名称不能为空'); return; }
      state.paperBusy = true;
      try {
        const result = await api('/nodes', { method: 'POST', body: { type: 'folder', name: draft.name, note: draft.note, color: draft.color, parent: null } });
        if (result.ok !== true) throw new Error(result.error || '新建失败');
        await loadPapers();
        showToast('文件夹已创建');
      } catch (error) { showToast(`新建失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'save-cart') {
      if (state.cart.size === 0) { showToast('试题栏还是空的，先勾几道题'); return; }
      // 与精品卷统一：走完整元数据弹窗（名称/阶段/年级/来源/标签/备注），不再只填名称（评审 P2-04）
      const meta = await pgMetaDialog({ name: `试卷 ${new Date().toISOString().slice(0, 10)}`, tags: [] });
      if (!meta) return;
      if (!meta.name) { showToast('试卷名称不能为空'); return; }
      state.paperBusy = true;
      try {
        const result = await api('/nodes', { method: 'POST', body: { type: 'paper', parent: null, ids: [...state.cart], ...meta } });
        if (result.ok !== true) throw new Error(result.error || '保存失败');
        await loadPapers();
        const warnText = Array.isArray(result.warnings) && result.warnings.length > 0 ? `（提示：${result.warnings[0]}）` : '';
        showToast(`已存入精品试卷树（${state.cart.size} 题）${warnText}`);
      } catch (error) { showToast(`保存失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'import') {
      state.paperBusy = true;
      try {
        const result = await api('/import-exports', { method: 'POST', body: {} });
        if (result.ok !== true) throw new Error(result.error || '导入失败');
        await loadPapers();
        showToast(`已导入 ${result.added} 张试卷（跳过 ${result.skipped} 个）`);
      } catch (error) { showToast(`导入失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'select-all-papers') {
      const papers = nodes.filter((entry) => entry.type === 'paper');
      if (state.paperChecked.size === papers.length) state.paperChecked.clear();
      else state.paperChecked = new Set(papers.map((entry) => entry.id));
      renderFilterTree();
      showToast(state.paperChecked.size ? `已勾选 ${state.paperChecked.size} 张试卷` : '已清空勾选');
      return;
    }
    if (action === 'batch-move') {
      const ids = [...state.paperChecked];
      if (ids.length === 0) { showToast('先勾选要移动的试卷（行尾小方框）'); return; }
      const target = await askPaperTarget(nodes, '');
      if (target === null) return;
      state.paperBusy = true;
      try {
        let moved = 0;
        for (const id of ids) {
          const result = await api(`/nodes/${encodeURIComponent(id)}`, { method: 'PATCH', body: { parent: target || null } });
          if (result.ok !== true) throw new Error(result.error || '移动失败');
          moved += 1;
        }
        if (target) {
          const byId = new Map(nodes.map((entry) => [entry.id, entry]));
          state.filterTreeExpanded.add(`paperFolder:${target}`);
          let cur = byId.get(target);
          while (cur?.parent) { state.filterTreeExpanded.add(`paperFolder:${cur.parent}`); cur = byId.get(cur.parent); }
        }
        state.paperChecked.clear();
        await refresh();
        const label = target ? (nodes.find((entry) => entry.id === target)?.name ?? '目标文件夹') : '根目录';
        showToast(`已移动 ${moved} 张试卷到「${label}」`);
      } catch (error) { showToast(`批量移动失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if ((action === 'rename' || action === 'delete' || action === 'move') && !node) return;
    if (action === 'move') {
      const target = await askPaperTarget(nodes, id);
      if (target === null) return;
      const current = node.parent ?? '';
      if (target === current) { showToast('已经在这个文件夹里了'); return; }
      state.paperBusy = true;
      try {
        const result = await api(`/nodes/${encodeURIComponent(id)}`, { method: 'PATCH', body: { parent: target || null } });
        if (result.ok !== true) throw new Error(result.error || '移动失败');
        if (target) {
          const byId = new Map(nodes.map((entry) => [entry.id, entry]));
          state.filterTreeExpanded.add(`paperFolder:${target}`);
          let cur = byId.get(target);
          while (cur?.parent) { state.filterTreeExpanded.add(`paperFolder:${cur.parent}`); cur = byId.get(cur.parent); }
        }
        await refresh();
        const label = target ? (nodes.find((entry) => entry.id === target)?.name ?? '目标文件夹') : '根目录';
        showToast(`已移动到「${label}」`);
      } catch (error) { showToast(`移动失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'rename') {
      const name = await askText({ title: '新的名称', value: node.name, placeholder: '名称', okText: '重命名' });
      if (!name?.trim() || name.trim() === node.name) return;
      state.paperBusy = true;
      try {
        const result = await api(`/nodes/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name: name.trim() } });
        if (result.ok !== true) throw new Error(result.error || '重命名失败');
        await loadPapers();
        showToast('已重命名');
      } catch (error) { showToast(`重命名失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'delete') {
      const label = node.type === 'folder' ? `文件夹「${node.name}」？其中试卷会移到上级，不会删除` : `试卷「${node.name}」？`;
      if (!window.confirm(`确定删除 ${label}`)) return;
      state.paperBusy = true;
      try {
        const result = await api(`/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (result.ok !== true) throw new Error(result.error || '删除失败');
        if (state.filters.paperId === id) state.filters.paperId = '';
        await refresh();
        showToast('已删除');
      } catch (error) { showToast(`删除失败：${error.message}`); }
      finally { state.paperBusy = false; }
    }
  }

  /* ================================================================== */
  /* 精品卷页（2026-12-09）                                              */
  /* 左侧：文件夹树 + 来源标签；右侧：试卷列表；详情用 #/papers/<id> 深链  */
  /* ================================================================== */

  const PG_META_LABELS = {
    stage: '阶段', grade: '年级', year: '年份', region: '地区',
    school: '来源学校', source: '来源', note: '备注'
  };
  const PG_STAGE_OPTIONS = ['', '阶段检测', '期中', '期末', '一模', '二模', '三模', '高考真题', '专题', '作业', '其他'];
  const PG_GRADE_OPTIONS = ['', '高一', '高二', '高三', '初中', '小学'];

  function pgPaperNodes() {
    return (state.paperGallery.nodes ?? []).filter((node) => node.type === 'paper');
  }
  function pgFolders() {
    return (state.paperGallery.nodes ?? []).filter((node) => node.type === 'folder');
  }
  function pgNodeById(id) {
    return (state.paperGallery.nodes ?? []).find((node) => node.id === id) ?? null;
  }
  function pgPaperById(id) {
    const node = pgNodeById(id);
    return node && node.type === 'paper' ? node : null;
  }
  /** 试卷的来源标签：优先 school，其次 source，最后按 origin 兜底。 */
  function pgSourceOf(node) {
    return String(node.school || node.source || (node.origin === 'export' ? '导出工程' : '手工建卷')).trim();
  }
  function pgMetaChips(node) {
    const chips = [];
    const push = (label, value) => { if (String(value ?? '').trim() !== '') chips.push(`<span class="pg-chip">${escapeHtml(label)}：${escapeHtml(String(value).trim())}</span>`); };
    push('阶段', node.stage);
    push('年级', node.grade);
    push('年份', node.year);
    push('地区', node.region);
    push('来源', pgSourceOf(node));
    if (Array.isArray(node.tags)) for (const tag of node.tags.slice(0, 4)) chips.push(`<span class="pg-chip pg-chip--tag">${escapeHtml(tag)}</span>`);
    return chips.join('');
  }

  /* 文件夹封面：纯 CSS 色块，无图片上传。 */
  const PG_FOLDER_COLORS = [
    { key: '', label: '自动配色' },
    { key: 'blue', label: '二中蓝' },
    { key: 'purple', label: '清华紫' },
    { key: 'teal', label: '青绿' },
    { key: 'red', label: '北大红' },
    { key: 'amber', label: '赭石' },
    { key: 'slate', label: '石板灰' }
  ];
  const PG_FOLDER_PALETTE = {
    blue: '#1D50A2', purple: '#660874', teal: '#0F766E',
    red: '#8B0012', amber: '#92400E', slate: '#334155'
  };
  const PG_FOLDER_AUTO = ['blue', 'purple', 'teal', 'red', 'amber', 'slate'];
  const pgCollator = (() => {
    try { return new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }); }
    catch { return { compare: (a, b) => String(a).localeCompare(String(b), 'zh') }; }
  })();
  function pgNaturalCompare(a, b) {
    return pgCollator.compare(String(a ?? ''), String(b ?? ''));
  }
  function pgFolderColorKey(node) {
    if (node?.color && PG_FOLDER_PALETTE[node.color]) return node.color;
    const seed = String(node?.name ?? '');
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    return PG_FOLDER_AUTO[hash % PG_FOLDER_AUTO.length];
  }
  function pgFolderColor(node) {
    return PG_FOLDER_PALETTE[pgFolderColorKey(node)] ?? PG_FOLDER_PALETTE.blue;
  }
  function pgOrderOf(node) {
    const raw = node?.order;
    if (raw === undefined || raw === null || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  /** 章节顺序：已手动排序的按 order；其余按自然排序（第2章 < 第10章）。 */
  function pgFolderSort(a, b) {
    const oa = pgOrderOf(a);
    const ob = pgOrderOf(b);
    if (oa !== null || ob !== null) {
      if (oa === null) return 1;
      if (ob === null) return -1;
      if (oa !== ob) return oa - ob;
    }
    return pgNaturalCompare(a?.name, b?.name) || String(a?.createdAt ?? '').localeCompare(String(b?.createdAt ?? ''));
  }
  /** 推荐分：下载量 + 题量 + 元数据完整度 + 近期更新。 */
  function pgRecommendScore(node) {
    const downloads = Number(node?.downloads) || 0;
    const count = Array.isArray(node?.ids) ? node.ids.length : 0;
    const metaFilled = ['stage', 'grade', 'year', 'region', 'school', 'source', 'note'].filter((field) => String(node?.[field] ?? '').trim() !== '').length;
    const tagCount = Array.isArray(node?.tags) ? node.tags.length : 0;
    const updated = Date.parse(node?.updatedAt ?? '');
    const recency = Number.isFinite(updated) ? Math.max(0, 30 - (Date.now() - updated) / 86400000) : 0;
    return downloads * 12 + Math.min(count, 60) * 0.4 + metaFilled * 1.2 + Math.min(tagCount, 5) * 0.8 + recency * 0.25;
  }
  function pgPaperSortCompare(sort, a, b) {
    if (sort === 'name') return pgNaturalCompare(a?.name, b?.name) || String(a?.createdAt ?? '').localeCompare(String(b?.createdAt ?? ''));
    if (sort === 'count') return (b?.ids?.length ?? 0) - (a?.ids?.length ?? 0) || pgRecommendScore(b) - pgRecommendScore(a);
    if (sort === 'created') return String(b?.createdAt ?? '').localeCompare(String(a?.createdAt ?? ''));
    if (sort === 'updated') return String(b?.updatedAt ?? '').localeCompare(String(a?.updatedAt ?? ''));
    // 默认（推荐）排序下：手动拖拽顺序 order 优先，未手动排序的按推荐分兜底
    const oa = pgOrderOf(a);
    const ob = pgOrderOf(b);
    if (oa !== null || ob !== null) {
      if (oa === null) return 1;
      if (ob === null) return -1;
      if (oa !== ob) return oa - ob;
    }
    return pgRecommendScore(b) - pgRecommendScore(a) || String(b?.updatedAt ?? '').localeCompare(String(a?.updatedAt ?? '')) || pgNaturalCompare(a?.name, b?.name);
  }
  function pgFolderById(id) {
    return (state.paperGallery.nodes ?? []).find((node) => node.id === id && node.type === 'folder') ?? null;
  }
  function pgChildrenOf(parentId) {
    const parent = parentId || null;
    return (state.paperGallery.nodes ?? []).filter((node) => (node.parent ?? null) === parent);
  }
  function pgSubfoldersOf(parentId) {
    return pgChildrenOf(parentId).filter((node) => node.type === 'folder').sort(pgFolderSort);
  }
  function pgDirectPapersOf(parentId) {
    return pgChildrenOf(parentId).filter((node) => node.type === 'paper');
  }
  function pgFolderStats(folderId) {
    const nodes = state.paperGallery.nodes ?? [];
    const allowed = paperDescendantIds(nodes, folderId);
    const papers = nodes.filter((node) => node.type === 'paper' && allowed.has(node.parent ?? ''));
    const folders = nodes.filter((node) => node.type === 'folder' && node.id !== folderId && allowed.has(node.id));
    const questions = new Set(papers.flatMap((node) => Array.isArray(node.ids) ? node.ids : [])).size;
    return { folders: folders.length, papers: papers.length, questions };
  }
  /** 当前文件夹（或根目录）整棵子树的统计：递归包含所有后代。 */
  function pgSubtreeStats(folderId) {
    const nodes = state.paperGallery.nodes ?? [];
    const allowed = folderId ? paperDescendantIds(nodes, folderId) : null;
    const papers = nodes.filter((node) => node.type === 'paper' && (allowed ? allowed.has(node.parent ?? '') : true));
    const folders = nodes.filter((node) => node.type === 'folder' && (allowed ? node.id !== folderId && allowed.has(node.id) : true));
    const questions = new Set(papers.flatMap((node) => Array.isArray(node.ids) ? node.ids : [])).size;
    return { folders: folders.length, papers: papers.length, questions };
  }
  /**
   * 文件夹内容视图：当前文件夹 + 所有子文件夹按目录层级递归展开。
   * 返回根块：{ folder, folderId, depth, folders(直属子文件夹), papers(直属试卷), blocks(子文件夹块) }。
   * 每层内 folders 在前、papers 在后，两类分组在渲染时分开排列、不混排；搜索按名称/备注/元数据过滤并保留命中子树。
   */
  function pgContentBlocks(rootId = state.paperGallery.folder) {
    const gallery = state.paperGallery;
    const search = String(gallery.search ?? '').trim().toLowerCase();
    const hitFolder = (node) => search === '' || String(node.name ?? '').toLowerCase().includes(search) || String(node.note ?? '').toLowerCase().includes(search);
    const hitPaper = (node) => search === '' || String(node.name ?? '').toLowerCase().includes(search) || pgMetaChips(node).toLowerCase().includes(search);
    const guard = new Set();
    const build = (folderId, depth, force) => {
      if (folderId) {
        if (guard.has(folderId)) return null;
        guard.add(folderId);
      }
      const childFolders = pgSubfoldersOf(folderId);
      const builtChildren = childFolders.map((child) => ({ child, block: build(child.id, depth + 1, false) }));
      const visibleChild = new Set(builtChildren.filter((entry) => entry.block).map((entry) => entry.child.id));
      const folders = childFolders.filter((child) => hitFolder(child) || visibleChild.has(child.id));
      const papers = pgDirectPapersOf(folderId).filter(hitPaper).sort((a, b) => pgPaperSortCompare(gallery.sort, a, b));
      const blocks = builtChildren.map((entry) => entry.block).filter(Boolean);
      const hasContent = folders.length > 0 || papers.length > 0 || blocks.length > 0;
      if (!force && !hasContent) return null;
      return { folder: folderId ? pgFolderById(folderId) : null, folderId, depth, folders, papers, blocks };
    };
    const rootFolder = rootId ? pgFolderById(rootId) : null;
    return build(rootFolder ? rootFolder.id : '', 0, true);
  }
  function pgFlattenBlocks(block) {
    const out = [];
    const walk = (entry) => {
      if (!entry) return;
      out.push(entry);
      for (const child of entry.blocks ?? []) walk(child);
    };
    walk(block);
    return out;
  }
  /** 中栏分页：文件夹导航由左栏承担，中栏只对「有试卷的层级」按深度优先顺序分页。 */
  function pgPaginateBlocks(flat, page, pageSize) {
    const size = Math.max(1, Number(pageSize) || 20);
    const levels = flat.filter((block) => block.papers.length > 0);
    const total = levels.reduce((sum, block) => sum + block.papers.length, 0);
    const pages = Math.max(1, Math.ceil(total / size));
    const current = Math.max(1, Math.min(Number(page) || 1, pages));
    const start = (current - 1) * size;
    const end = start + size;
    let offset = 0;
    const items = [];
    for (const block of levels) {
      const bStart = offset;
      const bEnd = offset + block.papers.length;
      offset = bEnd;
      const from = Math.max(start, bStart);
      const to = Math.min(end, bEnd);
      if (to > from) {
        items.push({ block, papers: block.papers.slice(from - bStart, to - bStart), continuation: from > bStart });
      }
    }
    return { items, total, pages, page: current };
  }
  function pgExpandPaperPath(folderId) {
    const byId = new Map((state.paperGallery.nodes ?? []).map((node) => [node.id, node]));
    let cur = byId.get(folderId);
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      state.filterTreeExpanded.add(`pgFolder:${cur.id}`);
      cur = cur.parent ? byId.get(cur.parent) : null;
    }
  }

  /** 试卷库读取失败的统一错误对象：优先透传服务端 error / message，避免只剩「试卷读取失败」兜底文案。 */
  function papersStoreError(data) {
    return new Error(data?.error || data?.message || '试卷读取失败');
  }

  /** 读取试卷库：瞬时失败（网络抖动 / 宿主短暂不可用）自动重试一次，仍失败才抛出真实原因。 */
  async function fetchPapersStoreWithRetry() {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const data = attempt === 0 ? await fetchPapersStore() : await apiJson(`${API_V2}/papers`);
        if (data?.ok === true) return data;
        lastError = papersStoreError(data);
      } catch (error) {
        lastError = error;
      }
      if (attempt === 0) await new Promise((resolve) => window.setTimeout(resolve, 400));
    }
    throw lastError || new Error('试卷读取失败');
  }

  async function loadPaperGallery(options = {}) {
    const gallery = state.paperGallery;
    const silent = options.silent === true;
    const hadNodes = (gallery.nodes?.length ?? 0) > 0;
    gallery.loading = true;
    gallery.error = null;
    renderPaperGallery();
    try {
      const data = await fetchPapersStoreWithRetry();
      syncPapersStores(data);
      gallery.stats = data.stats ?? null;
    } catch (error) {
      const message = error?.message ?? String(error);
      // 下载完成后的静默刷新失败不回退整页：保留当前列表，仅 toast 提示；
      // 手动/首次加载失败也不清空已有列表，由页面顶部提示条展示真实原因。
      if (silent && hadNodes) showToast(`试卷列表刷新失败：${message}（当前列表保持不变）`);
      else gallery.error = message;
      if (!hadNodes) gallery.nodes = [];
    } finally {
      gallery.loading = false;
    }
    if (gallery.folder && !pgFolderById(gallery.folder)) gallery.folder = '';
    if (gallery.folder) pgExpandPaperPath(gallery.folder);
    if (pgPicker.open && !pgPaperById(pgPicker.paperId)) pgPickerClose();
    renderPaperGallery();
    setNavPapersCount(gallery.stats?.papers ?? pgPaperNodes().length);
  }

  /** 进入精品卷：paperId 走详情深链；folderId 直达指定文件夹（null 表示沿用当前）。 */
  async function enterPaperGallery(paperId = '', folderId = null) {
    // 深链幂等：hashchange 由 openPaperDetail 自己的 syncManageHash 触发时，
    // detail 已是同一张卷且加载完，跳过重载，避免闪烁/重复请求。
    if (paperId && state.paperGallery.detail?.id === paperId && state.paperGallery.detail.loading === false) {
      if (state.paperGallery.detail.inline) showPaperGalleryListView();
      else showPaperDetailView();
      renderPaperDetail();
      return;
    }
    // 文件夹深链幂等：已加载且当前就在这个文件夹时，只重渲染，避免重复请求。
    if (!paperId && folderId !== null && state.paperGallery.nodes.length > 0
      && state.paperGallery.folder === folderId && !state.paperGallery.detail) {
      showPaperGalleryListView();
      renderPaperGallery();
      return;
    }
    state.paperGallery.detail = null;
    if (folderId !== null) {
      state.paperGallery.folder = folderId;
      state.paperGallery.page = 1;
    }
    if (paperId) {
      await loadPaperGallery();
      const node = pgPaperById(paperId);
      if (node) {
        // 深链打开试卷时回填其所属文件夹，保证三列中间内容与“收起详情”后落点一致。
        const parentId = node.parent && pgFolderById(node.parent) ? node.parent : '';
        if (folderId === null && state.paperGallery.folder !== parentId) {
          state.paperGallery.folder = parentId;
          state.paperGallery.page = 1;
          if (parentId) pgExpandPaperPath(parentId);
        }
        renderPaperGallery();
        await openPaperDetail(node.id, { syncHash: false });
      } else {
        showToast('这张试卷不存在或已删除');
        state.paperGallery.detail = null;
        renderPaperGallery();
      }
      return;
    }
    await loadPaperGallery();
    if (folderId !== null && folderId !== '' && !pgFolderById(folderId)) {
      showToast('这个文件夹不存在或已删除');
      state.paperGallery.folder = '';
      syncManageHash('papers');
    }
    showPaperGalleryListView();
    renderPaperGallery();
  }

  /** 打开指定文件夹（列表树 / 书架封面 / 面包屑共用），并同步文件夹深链。 */
  function openPaperFolder(folderId) {
    const next = String(folderId ?? '');
    if (next !== '' && !pgFolderById(next)) { showToast('文件夹不存在或已删除'); return; }
    if (pgPicker.open) pgPickerClose();
    const gallery = state.paperGallery;
    gallery.folder = next;
    gallery.page = 1;
    gallery.search = '';
    // 切换文件夹时收起内联详情，避免旧试卷详情与哈希停在旧卷上。
    if (gallery.detail) gallery.detail = null;
    const searchInput = $('#pg-search');
    if (searchInput) searchInput.value = '';
    if (next) pgExpandPaperPath(next);
    renderPaperGallery();
    syncManageHash('papers');
    const viewport = $('#viewport');
    if (viewport) viewport.scrollTop = 0;
  }

  /* CR-20（M8）：教师个人空间 —— 精品卷写入口门控。节点标注由 v4 响应给出（_pb4Writable/_pb4Target）；
     纯 v3（无 data-pb4-role）时一律可写，行为逐字不变。 */
  function pb4Scoped() { return Boolean(document.documentElement.dataset.pb4Role); }
  function pb4RoleName() { return document.documentElement.dataset.pb4Role || ''; }
  function pb4NodeWritable(node) { return !pb4Scoped() || Boolean(node && node._pb4Writable === true); }
  function pb4FolderTargetable(node) {
    if (!pb4Scoped()) return true;
    if (!node) return pb4RoleName() === 'admin';
    return node._pb4Target === true;
  }
  function pb4CopyTitle(node, fallback) {
    if (!pb4Scoped() || pb4NodeWritable(node)) return fallback;
    return pb4RoleName() === 'teacher' ? '复制到我的试卷' : fallback;
  }
  /** CR-21（M9）：管理员能力判定（纯 v3 无 data-pb4-role 时视为管理员，行为不变）。 */
  function pb4IsAdmin() {
    const role = document.documentElement.dataset.pb4Role;
    return !role || role === 'admin';
  }
  function pb4IsStudent() { return document.documentElement.dataset.pb4Role === 'student'; }
  /** 精品卷固定工具条（index.html 静态按钮）按当前文件夹可写性显隐；纯 v3 不处理。 */
  function pb4SyncPaperToolbar() {
    if (!pb4Scoped()) return;
    const gallery = state.paperGallery;
    const folder = gallery.folder ? pgFolderById(gallery.folder) : null;
    const canCreate = pb4FolderTargetable(folder);
    document.querySelectorAll('.pg-bar-actions [data-pg-action="new-folder"], .pg-bar-actions [data-pg-action="new-paper"]').forEach((btn) => {
      btn.style.display = canCreate ? '' : 'none';
    });
    const importBtn = document.querySelector('.pg-bar-actions [data-pg-action="import"]');
    if (importBtn) importBtn.style.display = pb4RoleName() === 'admin' ? '' : 'none';
    document.querySelectorAll('.pg-bar-actions [data-pg-action="import"], .pg-bar-actions [data-pg-action="new-folder"], .pg-bar-actions [data-pg-action="new-paper"]').forEach((btn) => {
      if (btn.style.display === 'none') btn.disabled = true; else btn.disabled = false;
    });
  }

  function pgTreeHtml(nodes, parent, term, depth, stack = new Set()) {
    const html = [];
    const folderList = nodes
      .filter((node) => node.type === 'folder' && (node.parent ?? null) === parent && !stack.has(node.id))
      .sort(pgFolderSort);
    for (const node of folderList) {
      if (term !== '' && !String(node.name).toLowerCase().includes(term) && !String(node.note ?? '').toLowerCase().includes(term)) continue;
      const key = `pgFolder:${node.id}`;
      const expanded = term !== '' || state.filterTreeExpanded.has(key);
      const id = escapeHtml(node.id);
      const treeWritable = pb4NodeWritable(node);
      const actions = `<span class="pg-tree-actions">
        ${treeWritable ? `<button type="button" data-pg-action="edit-folder" data-pg-id="${id}" title="编辑文件夹">✎</button>` : ''}
        ${node.space ? '' : `<button type="button" data-pg-action="copy" data-pg-id="${id}" title="${pb4CopyTitle(node, '深复制文件夹')}">⧉</button>`}
        ${treeWritable ? `<button type="button" data-pg-action="move" data-pg-id="${id}" title="移动到文件夹">⇥</button><button type="button" data-pg-action="delete" data-pg-id="${id}" title="删除文件夹">×</button>` : ''}
      </span>`;
      html.push(`<div class="pg-tree-row${state.paperGallery.folder === node.id ? ' is-active' : ''}" data-pg-folder="${id}" style="--pg-depth:${depth}">
        <button type="button" class="pg-tree-toggle" data-pg-toggle="${escapeHtml(key)}" title="展开/折叠">${expanded ? '▾' : '▸'}</button>
        <span class="pg-tree-label">📁 ${escapeHtml(node.name)}</span>${actions}
      </div>`);
      if (expanded) html.push(...pgTreeHtml(nodes, node.id, term, depth + 1, new Set([...stack, node.id])));
    }
    return html;
  }

  function renderPaperTree() {
    const holder = $('#pg-tree');
    if (!holder) return;
    const gallery = state.paperGallery;
    if (gallery.error && pgPaperNodes().length === 0) {
      holder.innerHTML = '<p class="pg-empty">暂时无法读取文件夹</p>';
      return;
    }
    if (gallery.loading && pgPaperNodes().length === 0) {
      holder.innerHTML = '<p class="pg-empty">正在读取试卷…</p>';
      return;
    }
    // 与书架共用左栏唯一搜索框：关键词同时筛选文件夹树与本层试卷
    const term = String(gallery.search ?? '').trim().toLowerCase();
    const rows = pgTreeHtml(gallery.nodes, null, term, 1);
    const html = [`<div class="pg-tree-row${gallery.folder === '' ? ' is-active' : ''}" data-pg-folder=""><span class="pg-tree-label">📚 全部试卷（${pgPaperNodes().length}）</span></div>`, ...rows];
    if (term !== '') {
      if (rows.length === 0) html.push('<p class="pg-empty">没有匹配的文件夹</p>');
    } else if (pb4FolderTargetable(gallery.folder ? pgFolderById(gallery.folder) : null)) {
      html.push('<button type="button" class="pg-tree-new" data-pg-action="new-folder" title="在当前层级新建文件夹"><span aria-hidden="true">＋</span><span>新建文件夹</span></button>');
    }
    holder.innerHTML = html.join('');
  }

  function pgVisiblePapers() {
    const gallery = state.paperGallery;
    let list = pgPaperNodes();
    if (gallery.folder !== '') {
      // 含子文件夹：递归收集后代
      const allowed = paperDescendantIds(gallery.nodes, gallery.folder);
      list = list.filter((node) => allowed.has(node.parent ?? ''));
    }
    const search = String(gallery.search ?? '').trim().toLowerCase();
    if (search !== '') list = list.filter((node) => String(node.name).toLowerCase().includes(search) || pgMetaChips(node).toLowerCase().includes(search));
    return [...list].sort((a, b) => pgPaperSortCompare(gallery.sort, a, b));
  }

  /** 书架页文件夹区：当前层子文件夹；搜索时跨层级匹配所有文件夹。 */
  function pgShelfFolders() {
    const gallery = state.paperGallery;
    const search = String(gallery.search ?? '').trim().toLowerCase();
    if (search !== '') {
      return (gallery.nodes ?? [])
        .filter((node) => node.type === 'folder'
          && (String(node.name ?? '').toLowerCase().includes(search) || String(node.note ?? '').toLowerCase().includes(search)))
        .sort(pgFolderSort);
    }
    return pgSubfoldersOf(gallery.folder);
  }

  /** 书架页试卷区：当前层直属试卷；搜索时跨层级匹配所有试卷。 */
  function pgShelfPapers() {
    const gallery = state.paperGallery;
    const search = String(gallery.search ?? '').trim().toLowerCase();
    let papers;
    if (search !== '') {
      papers = (gallery.nodes ?? []).filter((node) => node.type === 'paper'
        && (String(node.name ?? '').toLowerCase().includes(search) || pgMetaChips(node).toLowerCase().includes(search)));
    } else {
      papers = pgDirectPapersOf(gallery.folder);
    }
    return [...papers].sort((a, b) => pgPaperSortCompare(gallery.sort, a, b));
  }

  function pgPaperCardHtml(node, opts = {}) {
    const id = escapeHtml(node.id);
    const folder = node.parent ? pgNodeById(node.parent) : null;
    const chips = pgMetaChips(node);
    const active = state.paperGallery.detail?.id === node.id ? ' is-active' : '';
    const drag = opts.draggable ? ' draggable="true"' : '';
    const seq = opts.seq ? `<span class="pg-card-seq">${String(opts.seq).padStart(2, '0')}</span>` : '';
    return `<article class="pg-card${active}" data-pg-card="${id}"${drag}>${seq}
      <div class="pg-card-main" data-pg-action="open" data-pg-id="${id}" role="button" tabindex="0" title="打开试卷详情">
        <div class="pg-card-title">${escapeHtml(node.name)}</div>
        <div class="pg-card-chips">${chips || '<span class="pg-chip">未标注元数据</span>'}</div>
        <div class="pg-card-meta"><span>${(node.ids ?? []).length} 题</span><span>${folder ? `📁 ${escapeHtml(folder.name)}` : '根目录'}</span><span>更新 ${escapeHtml(String(node.updatedAt ?? '').slice(0, 10) || '—')}</span><span>${node.origin === 'export' ? '导出工程' : '手工建卷'}</span></div>
      </div>
      <div class="pg-card-actions">
        <button class="btn btn--ghost btn--sm" type="button" data-pg-action="open" data-pg-id="${id}">查看详情</button>
        <button class="btn btn--ghost btn--sm" type="button" data-pg-action="download" data-pg-id="${id}" title="复用 build 生成工程 + PDF，不进试题栏">下载</button>
        <button class="btn btn--ghost btn--sm" type="button" data-pg-action="add-all" data-pg-id="${id}">全部加入试题栏</button>
        ${pb4NodeWritable(node) ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="edit" data-pg-id="${id}" title="编辑试卷信息">试卷信息</button>` : ''}
        <button class="btn btn--ghost btn--sm" type="button" data-pg-action="copy" data-pg-id="${id}" title="${pb4CopyTitle(node, '深复制并递增命名')}">${pb4Scoped() && !pb4NodeWritable(node) ? '复制到我的试卷' : '复制'}</button>
        ${pb4NodeWritable(node) ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="move" data-pg-id="${id}" title="移动到文件夹">⇥</button>` : ''}
        <button class="btn btn--ghost btn--sm" type="button" disabled title="分析试卷接口预留">分析</button>
        ${pb4NodeWritable(node) ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="delete" data-pg-id="${id}" title="删除试卷">×</button>` : ''}
      </div>
    </article>`;
  }

  /** 精品卷 · 试卷书封：与文件夹书封同一套 .pg-book 装帧（书脊/内框/叠层/白字），统一主题色。 */
  function pgPaperBookHtml(node, opts = {}) {
    const id = escapeHtml(node.id);
    const name = escapeHtml(node.name);
    const active = state.paperGallery.detail?.id === node.id ? ' is-active' : '';
    const count = (node.ids ?? []).length;
    const origin = node.origin === 'export' ? '导出工程' : '手工建卷';
    const date = String(node.updatedAt ?? '').slice(5, 10) || '—';
    const parent = node.parent ? pgNodeById(node.parent) : null;
    const place = opts.search ? (parent ? parent.name : '根目录') : '';
    const meta = place ? `${place} · ${origin}` : `${origin} · ${date}`;
    const seq = opts.seq ? `卷 ${String(opts.seq).padStart(2, '0')}` : '';
    const drag = opts.draggable ? ' draggable="true"' : '';
    return `<article class="pg-book pg-book--paper${active}" data-pg-card="${id}"${drag}>
      <span class="pg-book-seq" aria-hidden="true">${seq}</span>
      <div class="pg-book-main" data-pg-action="open" data-pg-id="${id}" role="button" tabindex="0" title="打开试卷详情" aria-label="打开试卷详情：${name}">
        <div class="pg-book-initial"><span class="pg-book-num">${count}</span><span class="pg-book-unit">题</span></div>
        <div class="pg-book-info">
          <div class="pg-book-title" title="${name}">${name}</div>
          <div class="pg-book-meta" title="${escapeHtml(meta)}"><span>${escapeHtml(meta)}</span></div>
        </div>
      </div>
      <div class="pg-book-actions">
        <button type="button" data-pg-action="open" data-pg-id="${id}" title="查看详情" aria-label="查看详情"><svg class="icon"><use href="#i-eye"></use></svg></button>
        ${typeof window.PB4PaperFavBtnHtml === 'function' ? window.PB4PaperFavBtnHtml(node, 'icon') : ''}
        <button type="button" data-pg-action="add-all" data-pg-id="${id}" title="全部加入试题栏" aria-label="全部加入试题栏"><svg class="icon"><use href="#i-plus"></use></svg></button>
        ${pb4NodeWritable(node) ? `<button type="button" data-pg-action="edit" data-pg-id="${id}" title="试卷信息" aria-label="试卷信息"><svg class="icon"><use href="#i-pen"></use></svg></button>` : ''}
        <button type="button" data-pg-action="copy" data-pg-id="${id}" title="${pb4CopyTitle(node, '复制试卷')}" aria-label="${pb4CopyTitle(node, '复制试卷')}"><svg class="icon"><use href="#i-doc"></use></svg></button>
        ${pb4NodeWritable(node) ? `<button type="button" data-pg-action="move" data-pg-id="${id}" title="移动到文件夹" aria-label="移动到文件夹"><svg class="icon"><use href="#i-folder"></use></svg></button>
        <button type="button" data-pg-action="delete" data-pg-id="${id}" title="删除试卷" aria-label="删除试卷"><svg class="icon"><use href="#i-trash"></use></svg></button>` : ''}
      </div>
    </article>`;
  }

  /** 试题栏建卷入口的数量徽标：随 state.cart 实时同步，与试题栏实际题数一致。 */
  function pgCartBadgeHtml() {
    const count = state.cart?.size ?? 0;
    return `<span class="pg-cart-badge${count === 0 ? ' is-zero' : ''}">${count} 题</span>`;
  }
  function pgSyncCartButtons() {
    const count = state.cart?.size ?? 0;
    document.querySelectorAll('[data-pg-action="save-cart"], [data-paper-action="save-cart"]').forEach((button) => {
      const badge = button.querySelector('.pg-cart-badge');
      if (badge) {
        badge.textContent = `${count} 题`;
        badge.classList.toggle('is-zero', count === 0);
      }
      button.title = `当前试题栏共 ${count} 道题`;
    });
  }

  /** 精品卷分页：中栏单行紧凑布局（上/下一页 + 页码指示 + 每页数量 + 跳页）。 */
  function renderPaperPager(total) {
    const gallery = state.paperGallery;
    const pages = Math.max(1, Math.ceil(total / gallery.pageSize));
    gallery.page = Math.max(1, Math.min(gallery.page, pages));
    const page = gallery.page;
    document.querySelectorAll('[data-view="papers"] .pg-pager').forEach((pager) => {
      pager.hidden = total === 0;
      const info = pager.querySelector('[data-pager-info]');
      if (info) info.textContent = `共 ${total} 卷`;
      const size = pager.querySelector('[data-pager-size]');
      if (size && size.value !== String(gallery.pageSize)) size.value = String(gallery.pageSize);
      const holder = pager.querySelector('[data-pager-btns]');
      if (!holder) return;
      holder.innerHTML = `<button type="button" data-page="${page - 1}"${page <= 1 ? ' disabled' : ''} title="上一页" aria-label="上一页">‹</button><span class="pg-page-indicator" title="第 ${page}/${pages} 页">${page} / ${pages}</span><button type="button" data-page="${page + 1}"${page >= pages ? ' disabled' : ''} title="下一页" aria-label="下一页">›</button>`;
    });
  }

  /** 一个目录层级的渲染：右侧列表只展示试卷，文件夹导航统一交给左栏（书架书卡 / 目录树）。 */
  function pgLevelBlockHtml(item) {
    const { block, papers, continuation } = item;
    const nodes = state.paperGallery.nodes ?? [];
    const path = block.folder ? paperFolderPath(nodes, block.folder) : '';
    const dragEnabled = state.paperGallery.view === 'shelf' && String(state.paperGallery.search ?? '').trim() === '';
    const title = block.folder
      ? `<button type="button" class="pg-level-title" data-pg-folder="${escapeHtml(block.folderId)}" title="进入该文件夹">${escapeHtml(path || block.folder.name)}</button>`
      : '<strong class="pg-level-title">根目录</strong>';
    const paperGroup = `<div class="pg-level-group pg-level-group--papers">
        <div class="pg-level-group-label">试卷（${papers.length}${continuation ? ' · 续上页' : ''}）</div>
        <div class="pg-level-papers">${papers.map((node, index) => pgPaperCardHtml(node, dragEnabled ? { draggable: true, seq: index + 1 } : {})).join('')}</div>
      </div>`;
    return `<section class="pg-level-block" data-pg-level="${escapeHtml(block.folderId || '')}" data-pg-depth="${block.depth}">
      <header class="pg-level-head">
        ${title}
        <span class="pg-level-meta">本层 ${block.papers.length} 套试卷 · ${block.papers.reduce((sum, node) => sum + (node.ids ?? []).length, 0)} 题</span>
      </header>
      ${paperGroup}
    </section>`;
  }

  function renderPaperList() {
    const holder = $('#pg-list');
    if (!holder) return;
    const gallery = state.paperGallery;
    const search = String(gallery.search ?? '').trim();
    const papersCount = $('#pg-papers-count');
    const count = $('#pg-count');
    if (count) {
      const stats = pgSubtreeStats(gallery.folder);
      count.textContent = `文件夹 ${stats.folders} · 试卷 ${stats.papers} · 试题 ${stats.questions}${search ? ` · 搜索「${search}」` : ''}`;
    }
    // 读取失败由页面顶部 #pg-gallery-alert 统一提示；列表区只做占位，不再重复报错
    if (gallery.error && pgPaperNodes().length === 0) {
      holder.innerHTML = '<div class="pg-empty"><strong>暂时无法读取试卷列表</strong><p>请检查本地服务后点顶部「重试」。</p></div>';
      if (papersCount) papersCount.textContent = '';
      renderPaperPager(0);
      return;
    }
    if (gallery.loading && pgPaperNodes().length === 0) {
      holder.innerHTML = '<p class="pg-empty">正在读取试卷…</p>';
      if (papersCount) papersCount.textContent = '';
      renderPaperPager(0);
      return;
    }
    // 书架试卷区：只放当前层直属试卷（搜索时跨层级匹配）
    const papers = pgShelfPapers();
    const size = Math.max(1, Number(gallery.pageSize) || 18);
    const total = papers.length;
    const pages = Math.max(1, Math.ceil(total / size));
    gallery.page = Math.max(1, Math.min(Number(gallery.page) || 1, pages));
    const start = (gallery.page - 1) * size;
    const visible = papers.slice(start, start + size);
    if (papersCount) papersCount.textContent = search !== '' ? `匹配 ${total} 套` : `${total} 套`;
    renderPaperPager(total);
    // 新建试卷入口：与文件夹区「新建文件夹」同款虚线书卡，固定在当前页书封末尾（搜索态不显示，避免误以为建在搜索结果里）
    const newPaperCard = search === '' && pb4FolderTargetable(gallery.folder ? pgFolderById(gallery.folder) : null)
      ? '<button type="button" class="pg-book-new pg-book-new--paper" data-pg-action="new-paper" title="在当前文件夹新建试卷" aria-label="新建试卷"><span class="pg-book-new-plus" aria-hidden="true">＋</span><span class="pg-book-new-label">新建试卷</span></button>'
      : '';
    if (total === 0) {
      holder.innerHTML = search !== ''
        ? '<div class="pg-empty"><strong>没有匹配的试卷</strong><p>换个关键词试试。</p></div>'
        : `${newPaperCard}<div class="pg-shelf-empty-note"><strong>这个位置还没有试卷</strong><p>点「新建试卷」建第一套，也可以用顶部「更多 → 从试题栏建卷」。</p></div>`;
      return;
    }
    const dragEnabled = search === '';
    holder.innerHTML = visible
      .map((node, index) => pgPaperBookHtml(node, { seq: start + index + 1, draggable: dragEnabled, search }))
      .join('') + newPaperCard;
  }

  function pgBreadcrumbHtml() {
    const chain = [];
    let cur = state.paperGallery.folder ? pgFolderById(state.paperGallery.folder) : null;
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent ? pgFolderById(cur.parent) : null;
    }
    const html = [`<button type="button" data-pg-folder="" class="${chain.length === 0 ? 'is-current' : ''}">书架</button>`];
    for (let i = 0; i < chain.length; i += 1) {
      const node = chain[i];
      html.push('<span class="pg-crumb-sep">/</span>');
      if (i === chain.length - 1) html.push(`<span class="pg-crumb-current">${escapeHtml(node.name)}</span>`);
      else html.push(`<button type="button" data-pg-folder="${escapeHtml(node.id)}">${escapeHtml(node.name)}</button>`);
    }
    return html.join('');
  }

  /**
   * 书架文件夹区空态：用无交互的占位书卡（与 .pg-book 同款书脊/叠层/封面配色/文字层级）承载原提示文案，
   * 不新增任何交互（pointer-events:none，不渲染操作按钮、不响应拖拽/点击）。
   */
  function pgShelfEmptyBookHtml(text) {
    // 长文案在语义停顿处断行（不改字词），避免窄书封上出现「…子文 / 件」的孤字
    const title = text === '当前层级还没有子文件夹' ? `当前层级<br>还没有子文件夹` : escapeHtml(text);
    return `<div class="pg-book pg-book--empty" style="--pg-book-color:#6F7480">
      <div class="pg-book-main">
        <div class="pg-book-info"><div class="pg-book-title">${title}</div></div>
        <div class="pg-book-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5c-1.6-1.2-3.6-1.7-6-1.5v11c2.4-.2 4.4.3 6 1.5 1.6-1.2 3.6-1.7 6-1.5v-11c-2.4-.2-4.4.3-6 1.5z"/><path d="M12 6.5v10"/></svg></div>
      </div>
    </div>`;
  }

  /** 书架页文件夹区：当前层子文件夹书卡（彩色封面）+ 末尾新建文件夹虚线卡；无子文件夹时整区收起。 */
  function renderPaperShelfFolders() {
    const gallery = state.paperGallery;
    const section = $('#pg-folders-section');
    const foldersHolder = $('#pg-shelf-folders');
    const foldersCount = $('#pg-shelf-folders-count');
    const crumb = $('#pg-breadcrumb');
    const loadFailed = Boolean(gallery.error) && pgPaperNodes().length === 0;
    if (crumb) crumb.innerHTML = loadFailed ? '' : pgBreadcrumbHtml();
    if (!foldersHolder) return;
    const showSection = (show) => { if (section) section.hidden = !show; };
    // 读取失败 / 读取中：错误与占位由页面顶部提示和试卷区负责，文件夹区收起
    if (loadFailed) {
      if (foldersCount) foldersCount.textContent = '';
      foldersHolder.innerHTML = '';
      showSection(false);
      return;
    }
    if (gallery.loading && pgPaperNodes().length === 0) {
      if (foldersCount) foldersCount.textContent = '';
      foldersHolder.innerHTML = '';
      showSection(false);
      return;
    }
    const search = String(gallery.search ?? '').trim();
    const folders = pgShelfFolders();
    // 无子文件夹时整区收起，不留空白；新建文件夹入口在工具条顶栏（＋ 新建文件夹、＋ 新建试卷并排）
    if (search === '' && folders.length === 0) {
      if (foldersCount) foldersCount.textContent = '';
      foldersHolder.innerHTML = '';
      showSection(false);
      return;
    }
    showSection(true);
    const newFolderCard = pb4FolderTargetable(gallery.folder ? pgFolderById(gallery.folder) : null)
      ? `<button type="button" class="pg-book-new" data-pg-action="new-folder" title="在当前层级新建文件夹" aria-label="新建文件夹"><span class="pg-book-new-plus" aria-hidden="true">＋</span><span class="pg-book-new-label">新建文件夹</span></button>`
      : '';
    const bookHtml = folders.map((node, index) => {
      const stats = pgFolderStats(node.id);
      const color = pgFolderColor(node);
      const id = escapeHtml(node.id);
      const draggable = search === '' ? ' draggable="true"' : '';
      const note = String(node.note ?? '').trim();
      const meta = [
        ...(stats.folders > 0 ? [`<span>${stats.folders} 个文件夹</span>`] : []),
        `<span>${stats.papers} 套试卷</span>`
      ].join('');
      const folderWritable = pb4NodeWritable(node);
      const displayName = node.space && node._pb4OwnerName ? `${String(node.name ?? '')} · ${String(node._pb4OwnerName)}` : String(node.name ?? '');
      return `<article class="pg-book${node.space ? ' pg-book--space' : ''}${pb4Scoped() && !folderWritable ? ' pg-book--readonly' : ''}" data-pg-book="${id}" data-pg-parent="${escapeHtml(node.parent ?? '')}"${node.space ? ' data-pg-space="1"' : ''} style="--pg-book-color:${color}"${draggable}>
        <span class="pg-book-seq">${String(index + 1).padStart(2, '0')}</span>
        <div class="pg-book-main" data-pg-folder="${id}" role="button" tabindex="0" title="打开文件夹">
          <div class="pg-book-initial"><span class="pg-book-num">${stats.questions}</span><span class="pg-book-unit">题</span></div>
          <div class="pg-book-info">
            <div class="pg-book-title" title="${escapeHtml(displayName)}">${node.space ? '🔒 ' : ''}${escapeHtml(displayName)}</div>
            <div class="pg-book-meta">${meta}</div>
          </div>
          ${note ? `<div class="pg-book-note" title="${escapeHtml(note)}">${escapeHtml(note)}</div>` : ''}
        </div>
        <div class="pg-book-actions">
          ${folderWritable ? `<button type="button" data-pg-action="edit-folder" data-pg-id="${id}" title="编辑文件夹元数据">✎</button>` : ''}
          ${node.space ? '' : `<button type="button" data-pg-action="copy" data-pg-id="${id}" title="${pb4CopyTitle(node, '深复制文件夹（含内容）')}" aria-label="${pb4CopyTitle(node, '深复制文件夹（含内容）')}">⧉</button>`}
          ${folderWritable ? `<button type="button" data-pg-action="move" data-pg-id="${id}" title="移动到文件夹">⇥</button>
          <button type="button" data-pg-action="delete" data-pg-id="${id}" title="删除文件夹">×</button>` : ''}
        </div>
      </article>`;
    }).join('');
    if (search !== '') {
      // 搜索中不显示新建入口，避免误以为建在搜索结果里
      foldersHolder.innerHTML = folders.length === 0 ? pgShelfEmptyBookHtml('没有匹配的文件夹') : bookHtml;
    } else {
      // 新建文件夹固定为当前层级文件夹列表末尾的虚线书卡
      foldersHolder.innerHTML = bookHtml + newFolderCard;
    }
    if (foldersCount) foldersCount.textContent = search !== '' ? `匹配 ${folders.length} 个` : `${folders.length} 个`;
  }

  function setPaperView(view) {
    const next = view === 'list' ? 'list' : 'shelf';
    if (state.paperGallery.view === next) return;
    state.paperGallery.view = next;
    try { localStorage.setItem('physics-bank-v2.papers.view', next); } catch { /* ignore */ }
    renderPaperGallery();
  }

  /**
   * 精品卷书架页：一个页面内完成所有浏览——上排当前层文件夹书封、下排当前层试卷书封，
   * 点文件夹原地换层、点试卷滑出底部详情；不设文件夹抽屉，也不再切换列表视图。
   */
  function renderPaperGallery() {
    if (state.space !== 'papers') return;
    // 读取失败提示统一放在工具条下方通栏
    const alert = $('#pg-gallery-alert');
    if (alert) {
      const message = String(state.paperGallery.error ?? '');
      if (message) {
        alert.hidden = false;
        alert.innerHTML = `<strong>试卷列表读取失败</strong><span class="pg-gallery-alert-msg">${escapeHtml(message)}</span><button class="btn btn--ghost btn--sm" type="button" data-pg-action="refresh">重试</button>`;
      } else {
        alert.hidden = true;
        alert.innerHTML = '';
      }
    }
    renderPaperShelfFolders();
    renderPaperList();
    renderPaperDetail();
    pb4SyncPaperToolbar();
    pgSyncCartButtons();
    if (pgPicker.open) pgPickerPosition();
  }

  /* -------------------------- 元数据弹窗 -------------------------- */

  function pgMetaDialog(node) {
    const isNew = !node;
    const draft = node ? { ...node } : { name: '', stage: '', grade: '', year: '', region: '', school: '', source: '', note: '', tags: [] };
    const options = (values, current) => values.map((value) => `<option value="${escapeHtml(value)}"${String(current ?? '') === value ? ' selected' : ''}>${escapeHtml(value || '（未标）')}</option>`).join('');
    const overlay = document.createElement('div');
    overlay.className = 'pg-modal-overlay';
    overlay.innerHTML = `<div class="pg-modal" role="dialog" aria-modal="true" aria-label="${isNew ? '新建试卷' : '编辑试卷信息'}">
      <header class="pg-modal-head">
        <strong>${isNew ? '新建试卷' : '编辑试卷信息'} · ${isNew ? '' : escapeHtml(node.id)}</strong>
        <button class="icon-btn" type="button" data-pg-modal="cancel" aria-label="关闭">×</button>
      </header>
      <div class="pg-modal-body">
        <label class="field field--wide"><span>试卷名称</span><input id="pg-meta-name" value="${escapeHtml(draft.name ?? '')}" placeholder="如：2026-12 第一周作业"></label>
        <label class="field"><span>阶段</span><select id="pg-meta-stage">${options(PG_STAGE_OPTIONS, draft.stage)}</select></label>
        <label class="field"><span>年级</span><select id="pg-meta-grade">${options(PG_GRADE_OPTIONS, draft.grade)}</select></label>
        <label class="field"><span>年份</span><input id="pg-meta-year" value="${escapeHtml(draft.year ?? '')}" placeholder="2026"></label>
        <label class="field"><span>地区</span><input id="pg-meta-region" value="${escapeHtml(draft.region ?? '')}" placeholder="河北 / 石家庄"></label>
        <label class="field field--wide"><span>来源学校</span><input id="pg-meta-school" value="${escapeHtml(draft.school ?? '')}" placeholder="如：石家庄二中"></label>
        <label class="field field--wide"><span>来源说明</span><input id="pg-meta-source" value="${escapeHtml(draft.source ?? '')}" placeholder="如：2026 届高三一轮复习"></label>
        <label class="field field--wide"><span>标签（逗号分隔）</span><input id="pg-meta-tags" value="${escapeHtml(Array.isArray(draft.tags) ? draft.tags.join('，') : '')}" placeholder="一轮复习，力学"></label>
        <label class="field field--wide"><span>备注</span><textarea id="pg-meta-note" rows="3" placeholder="卷子说明、 use 场景…">${escapeHtml(draft.note ?? '')}</textarea></label>
        <p class="pg-modal-hint">只写试卷信息（papers.json），不改题目正文、答案与配图。</p>
      </div>
      <footer class="pg-modal-foot">
        <button class="btn btn--ghost btn--sm" type="button" data-pg-modal="cancel">取消</button>
        <button class="btn btn--primary btn--sm" type="button" data-pg-modal="ok">${isNew ? '创建' : '保存'}</button>
      </footer>
    </div>`;
    document.body.appendChild(overlay);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      const onKey = (event) => { if (event.key === 'Escape') finish(null); };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) { finish(null); return; }
        const button = event.target.closest('[data-pg-modal]');
        if (!button) return;
        if (button.dataset.pgModal === 'cancel') { finish(null); return; }
        const val = (id) => overlay.querySelector(id)?.value ?? '';
        finish({
          name: val('#pg-meta-name').trim(),
          stage: val('#pg-meta-stage'),
          grade: val('#pg-meta-grade'),
          year: val('#pg-meta-year').trim(),
          region: val('#pg-meta-region').trim(),
          school: val('#pg-meta-school').trim(),
          source: val('#pg-meta-source').trim(),
          note: val('#pg-meta-note').trim(),
          tags: val('#pg-meta-tags').split(/[,，]/).map((v) => v.trim()).filter(Boolean)
        });
      });
      overlay.querySelector('#pg-meta-name')?.focus();
    });
  }

  /* -------------------------- 文件夹弹窗 -------------------------- */

  function pgFolderDialog(node = null, parentId = null) {
    const isNew = !node;
    const parent = parentId ? pgFolderById(parentId) : null;
    const parentLabel = parent ? paperFolderPath(state.paperGallery.nodes, parent) : '根目录（书架顶层）';
    const draft = node
      ? { name: node.name ?? '', note: node.note ?? '', color: node.color ?? '' }
      : { name: '', note: '', color: '' };
    const colorOptions = PG_FOLDER_COLORS
      .map((item) => `<option value="${escapeHtml(item.key)}"${String(draft.color ?? '') === item.key ? ' selected' : ''}>${escapeHtml(item.label)}</option>`)
      .join('');
    const overlay = document.createElement('div');
    overlay.className = 'pg-modal-overlay';
    overlay.innerHTML = `<div class="pg-modal pg-folder-modal" role="dialog" aria-modal="true" aria-label="${isNew ? '新建文件夹' : '编辑文件夹'}">
      <header class="pg-modal-head">
        <strong>${isNew ? '新建文件夹' : `编辑文件夹 · ${escapeHtml(node.id)}`}</strong>
        <button class="icon-btn" type="button" data-pg-modal="cancel" aria-label="关闭">×</button>
      </header>
      <div class="pg-modal-body">
        <label class="field field--wide"><span>文件夹名称</span><input id="pg-folder-name" value="${escapeHtml(draft.name)}" placeholder="如：力学篇 / 第一章 运动的描述"></label>
        <label class="field"><span>封面配色（纯 CSS 色块）</span><select id="pg-folder-color">${colorOptions}</select></label>
        <p class="pg-folder-parent">上级位置：${escapeHtml(parentLabel)}</p>
        <label class="field field--wide"><span>备注</span><textarea id="pg-folder-note" rows="3" placeholder="用途、范围说明…">${escapeHtml(draft.note)}</textarea></label>
        <p class="pg-modal-hint">只写文件夹元数据（papers.json），不改文件夹内试卷与题目。</p>
      </div>
      <footer class="pg-modal-foot">
        <button class="btn btn--ghost btn--sm" type="button" data-pg-modal="cancel">取消</button>
        <button class="btn btn--primary btn--sm" type="button" data-pg-modal="ok">${isNew ? '创建' : '保存'}</button>
      </footer>
    </div>`;
    document.body.appendChild(overlay);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      const onKey = (event) => { if (event.key === 'Escape') finish(null); };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) { finish(null); return; }
        const button = event.target.closest('[data-pg-modal]');
        if (!button) return;
        if (button.dataset.pgModal === 'cancel') { finish(null); return; }
        finish({
          name: (overlay.querySelector('#pg-folder-name')?.value ?? '').trim(),
          color: overlay.querySelector('#pg-folder-color')?.value ?? '',
          note: (overlay.querySelector('#pg-folder-note')?.value ?? '').trim()
        });
      });
      overlay.querySelector('#pg-folder-name')?.focus();
    });
  }

  /** 删除确认：文件夹提供「仅删除（内容上移）」与「连同内容一起删除」。 */
  function pgDeleteDialog(node) {
    const isFolder = node.type === 'folder';
    let childFolders = 0;
    let childPapers = 0;
    if (isFolder) {
      const doomed = paperDescendantIds(state.paperGallery.nodes, node.id);
      const descendants = (state.paperGallery.nodes ?? []).filter((entry) => entry.id !== node.id && doomed.has(entry.id));
      childFolders = descendants.filter((entry) => entry.type === 'folder').length;
      childPapers = descendants.filter((entry) => entry.type === 'paper').length;
    }
    const overlay = document.createElement('div');
    overlay.className = 'pg-modal-overlay';
    overlay.innerHTML = `<div class="pg-modal" role="dialog" aria-modal="true" aria-label="${isFolder ? '删除文件夹' : '删除试卷'}">
      <header class="pg-modal-head">
        <strong>删除${isFolder ? '文件夹' : '试卷'}</strong>
        <button class="icon-btn" type="button" data-pg-delete="cancel" aria-label="关闭">×</button>
      </header>
      <div class="pg-modal-body">
        <p class="pg-delete-text">${isFolder
          ? `确定处理文件夹「<strong>${escapeHtml(node.name)}</strong>」？其中包含 <strong>${childFolders}</strong> 个子文件夹、<strong>${childPapers}</strong> 张试卷。`
          : `确定删除试卷「<strong>${escapeHtml(node.name)}</strong>」？只删试卷集合，不影响题库中的题目本体。`}</p>
        ${isFolder ? '<p class="pg-delete-warn">“仅删除文件夹”会把全部子文件夹与试卷上移到上级；“连同内容一起删除”会移除该文件夹下所有子文件夹与试卷，不可撤销。</p>' : ''}
      </div>
      <footer class="pg-modal-foot">
        <button class="btn btn--ghost btn--sm" type="button" data-pg-delete="cancel">取消</button>
        ${isFolder
          ? '<button class="btn btn--ghost btn--sm" type="button" data-pg-delete="keep">仅删除文件夹</button><button class="btn btn--danger btn--sm pg-danger-btn" type="button" data-pg-delete="cascade">连同内容一起删除</button>'
          : '<button class="btn btn--danger btn--sm pg-danger-btn" type="button" data-pg-delete="paper">删除试卷</button>'}
      </footer>
    </div>`;
    document.body.appendChild(overlay);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      const onKey = (event) => { if (event.key === 'Escape') finish(null); };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) { finish(null); return; }
        const button = event.target.closest('[data-pg-delete]');
        if (!button) return;
        const choice = button.dataset.pgDelete;
        if (choice === 'cancel') finish(null);
        else if (choice === 'keep' || choice === 'cascade' || choice === 'paper') finish(choice);
      });
      overlay.querySelector('[data-pg-delete="cancel"]')?.focus();
    });
  }

  async function pgSaveMeta(id, meta, parent = null) {
    if (!meta.name) { showToast('试卷名称不能为空'); return id ? false : ''; }
    try {
      const result = await apiJson(`${API_V2}/papers/nodes${id ? `/${encodeURIComponent(id)}` : ''}`, {
        method: id ? 'PATCH' : 'POST',
        body: id ? meta : { ...meta, type: 'paper', parent: parent || null, ids: meta.ids ?? [] }
      });
      if (result.ok !== true) throw new Error(result.error || '保存失败');
      await loadPaperGallery();
      const warnText = Array.isArray(result.warnings) && result.warnings.length > 0 ? `（提示：${result.warnings[0]}）` : '';
      showToast(id ? '试卷信息已保存' : `试卷已创建${warnText}`);
      return id ? true : (result.node?.id ?? '');
    } catch (error) {
      showToast(`保存失败：${error.message}`);
      return id ? false : '';
    }
  }

  /* -------------------------- 试卷操作 -------------------------- */

  async function pgAddAllToCart(id) {
    const node = pgPaperById(id);
    if (!node) return;
    const ids = (node.ids ?? []).filter(Boolean);
    if (ids.length === 0) { showToast('这张卷子还没有题目'); return; }
    const detailItems = state.paperGallery.detail?.items ?? [];
    let added = 0;
    for (const itemId of ids) {
      if (state.cart.has(itemId)) continue;
      const item = state.bank.items.find((entry) => entry.id === itemId)
        ?? detailItems.find((entry) => entry.id === itemId)
        ?? state.cartData.get(itemId) ?? null;
      state.cart.add(itemId);
      if (item) state.cartData.set(itemId, item);
      added += 1;
    }
    if (added === 0) { showToast(`「${node.name}」的题目已经在试题栏里`); return; }
    // 批量入栏：一次写入 + 一次渲染（评审 P2-11）
    writeCart();
    syncAllCartCardStates();
    renderBank();
    syncCartUI();
    showToast(`「${node.name}」已加入试题栏（新增 ${added} 题，共 ${state.cart.size} 题）`);
  }

  /** 下载整卷前的轻量确认框：预填节点 exportConfig / legacy 默认，可单次覆盖并可回写默认配置（不含答题卡配置）。 */
  function pgDownloadDialog(node, config) {
    return new Promise((resolve) => {
      const groupLabels = [['none', '不分组'], ['track', '按轨道'], ['type', '按题型'], ['board', '按板块'], ['difficulty', '按难度'], ['kind', '按种类'], ['source', '按来源']];
      const groupOptions = groupLabels.map(([value, label]) => `<option value="${value}"${config.groupBy === value ? ' selected' : ''}>${label}</option>`).join('');
      const dialog = document.createElement('dialog');
      dialog.className = 'ask-modal';
      const checkRow = (id, checked, text) => `<label class="field-inline pgdl-row pgdl-row--check"><span class="pgdl-label" aria-hidden="true"></span><span class="pgdl-check"><input id="${id}" type="checkbox"${checked ? ' checked' : ''}> ${text}</span></label>`;
      dialog.innerHTML = `<form method="dialog" class="ask-modal-box pgdl-box">
        <h3>下载整卷（${(node.ids ?? []).length} 题）</h3>
        <p class="fineprint pgdl-tip">预填为该卷保存的导出配置${node.exportConfig ? '' : '（该卷尚无保存配置，按默认）'}；本次可临时覆盖。</p>
        <label class="field-inline pgdl-row"><span class="pgdl-label">导出模板</span><select id="pgdl-template"><option value="guaExam"${config.template !== 'guaLearningPlan' ? ' selected' : ''}>试卷 guaExam（默认）</option><option value="guaLearningPlan"${config.template === 'guaLearningPlan' ? ' selected' : ''}>学案 guaLearningPlan</option></select></label>
        <label class="field-inline pgdl-row"><span class="pgdl-label">标题</span><input id="pgdl-title" type="text" maxlength="120" value="${escapeHtml(config.title || node.name || '物理题库导出')}" placeholder="卷头第 1 行（PDF 与工程标题）"></label>
        <label class="field-inline pgdl-row"><span class="pgdl-label">试卷信息</span><input id="pgdl-info" type="text" maxlength="200" value="${escapeHtml(config.paperInfo || '')}" placeholder="卷头第 3 行：考试时间/时长，或学校、姓名等（留空用导出日期）"></label>
        <label class="field-inline pgdl-row"><span class="pgdl-label">分组方式</span><select id="pgdl-group">${groupOptions}</select></label>
        ${checkRow('pgdl-print', config.printAnswer, '带答案版（printanswer）')}
        ${checkRow('pgdl-compile', config.compile !== false, '编译成 PDF')}
        ${checkRow('pgdl-keep', config.clean === false, '保留编译中间文件')}
        ${checkRow('pgdl-save-default', false, '同时保存为该卷默认配置')}
        <div class="ask-modal-actions"><button class="btn btn--ghost btn--sm" type="submit" value="cancel">取消</button><button class="btn btn--primary btn--sm" type="submit" value="ok">开始下载</button></div>
      </form>`;
      document.body.append(dialog);
      const q = (sel) => dialog.querySelector(sel);
      dialog.addEventListener('close', () => {
        const ok = dialog.returnValue === 'ok';
        if (!ok) { dialog.remove(); resolve(null); return; }
        const next = {
          template: q('#pgdl-template')?.value === 'guaLearningPlan' ? 'guaLearningPlan' : 'guaExam',
          title: String(q('#pgdl-title')?.value || '').trim().slice(0, 120) || node.name || '物理题库导出',
          paperInfo: String(q('#pgdl-info')?.value || '').trim().slice(0, 200),
          groupBy: q('#pgdl-group')?.value || 'none',
          printAnswer: q('#pgdl-print')?.checked === true,
          compile: q('#pgdl-compile')?.checked === true,
          clean: q('#pgdl-keep')?.checked !== true
        };
        const saveDefault = q('#pgdl-save-default')?.checked === true;
        dialog.remove();
        resolve({ config: next, saveDefault });
      });
      dialog.showModal();
    });
  }

  async function pgDownload(id) {
    const node = pgPaperById(id);
    if (!node) return;
    const ids = (node.ids ?? []).filter(Boolean);
    if (ids.length === 0) { showToast('这张卷子还没有题目，无法下载'); return; }
    // legacy 默认：老节点无 exportConfig 时按试卷模板 guaExam / 不分组 / 不带答案 / 编译并清理；不含答题卡配置
    const legacy = {
      template: 'guaExam', title: node.name || '', paperInfo: '', groupBy: 'none', printAnswer: false,
      compile: true, clean: true
    };
    const saved = node.exportConfig && typeof node.exportConfig === 'object' ? node.exportConfig : null;
    const initial = saved ? { ...legacy, ...saved, paperInfo: typeof saved.paperInfo === 'string' ? saved.paperInfo : '' } : legacy;
    const choice = await pgDownloadDialog(node, initial);
    if (!choice) return;
    if (choice.error) { showToast(choice.error); return; }
    const config = choice.config;
    const buttons = [...document.querySelectorAll(`[data-pg-action="download"][data-pg-id="${CSS.escape(id)}"]`)];
    const restores = buttons.map((button) => button.textContent);
    buttons.forEach((button) => { button.disabled = true; button.textContent = '导出中…'; });
    try {
      if (choice.saveDefault === true) {
        const patched = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}`, {
          method: 'PATCH', body: { exportConfig: config }
        });
        if (patched.ok !== true) throw new Error(patched.message || patched.error || '保存默认配置失败');
      }
      const result = await buildProject({
        ids,
        template: config.template,
        title: config.title || node.name || '物理题库导出',
        paperInfo: config.paperInfo || '',
        printAnswer: config.printAnswer === true,
        groupBy: config.groupBy || 'none',
        compile: config.compile !== false,
        open: false,
        clean: config.clean !== false
      });
      if (result.ok !== true) throw new Error(result.message || result.error || '导出失败');
      // P1-04：编译失败按失败提示，不增加下载次数；工程 ZIP 仍照常下载，避免用户空手而归
      const compile = result.compile ?? null;
      const compileFailed = compile !== null && compile.ok !== true;
      if (compileFailed) {
        if (result.outRel) await downloadBankRelSeq([result.outRel]);
        const detail = String(compile?.logTail || '').trim().slice(-200);
        throw new Error(`编译失败（工程 ZIP 已下载，PDF 未生成）：${compile?.error || '未知错误'}${detail ? ` — ${detail}` : ''}`);
      }
      // 下载清单：PDF（已编译）+ 工程 ZIP（服务端把 outDir 打包为 zip）；编译未勾选时只有 ZIP
      const files = [];
      if (result.pdfRel) files.push(result.pdfRel);
      if (result.outRel) files.push(result.outRel);
      if (files.length === 0) throw new Error('导出结果缺少 PDF 与工程文件');
      await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}`, {
        method: 'PATCH', body: { downloads: (Number(node.downloads) || 0) + 1 }
      }).catch(() => {});
      const warnCount = Array.isArray(result.warnings) ? result.warnings.length : 0;
      await downloadBankRelSeq(files);
      const gotPdf = Boolean(result.pdfRel);
      const gotZip = Boolean(result.outRel);
      const kind = gotPdf && gotZip ? 'PDF + 工程 ZIP' : gotZip ? '工程 ZIP' : 'PDF';
      showToast(`已下载 ${kind}：${result.count} 题${warnCount > 0 ? `（${warnCount} 条警告）` : ''}`);
      // 下载完成后的统计刷新静默进行：瞬时失败只 toast，不再把整页打成「试卷读取失败」
      await loadPaperGallery({ silent: true });
    } catch (error) {
      showToast(`导出失败：${error.message}`);
    } finally {
      buttons.forEach((button, index) => { button.disabled = false; button.textContent = restores[index]; });
    }
  }

  async function pgCreateFolder(parentId) {
    const parent = parentId ? pgFolderById(parentId) : null;
    if (parentId && !parent) { showToast('上级文件夹不存在'); return; }
    const draft = await pgFolderDialog(null, parentId || null);
    if (!draft) return false;
    if (!draft.name) { showToast('文件夹名称不能为空'); return false; }
    state.paperBusy = true;
    try {
      const result = await apiJson(`${API_V2}/papers/nodes`, {
        method: 'POST',
        body: { type: 'folder', name: draft.name, note: draft.note, color: draft.color, parent: parentId || null }
      });
      if (result.ok !== true) throw new Error(result.error || '新建失败');
      if (parentId) state.filterTreeExpanded.add(`pgFolder:${parentId}`);
      await loadPaperGallery();
      showToast('文件夹已创建');
      return true;
    } catch (error) { showToast(`新建失败：${error.message}`); return false; }
    finally { state.paperBusy = false; }
  }

  /** 保存试卷题目序列（增删/调序），并刷新当前详情与题库侧缓存（评审 P2-05）。 */
  async function pgSavePaperIds(nodeId, nextIds, okText = '') {
    if (state.paperBusy) return false;
    state.paperBusy = true;
    try {
      const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'PATCH', body: { ids: nextIds }
      });
      if (result.ok !== true) throw new Error(result.error || result.message || '保存失败');
      const nodes = state.paperGallery.nodes ?? [];
      const index = nodes.findIndex((entry) => entry.id === nodeId);
      const merged = result.node
        ? { ...(index >= 0 ? nodes[index] : {}), ...result.node, ids: Array.isArray(result.node.ids) ? result.node.ids : nextIds }
        : null;
      if (index >= 0 && merged) nodes[index] = merged;
      const detail = state.paperGallery.detail;
      if (detail?.id === nodeId) {
        const keep = {
          view: detail.view === 'type' ? 'type' : 'order',
          style: detail.style === 'simple' ? 'simple' : 'full',
          showAnswers: detail.showAnswers === true,
          answerOverrides: detail.answerOverrides,
          scrollTop: pgDetailScrollTop()
        };
        detail.node = merged ?? { ...(detail.node ?? {}), ids: nextIds };
        await openPaperDetail(nodeId, { inline: detail.inline === true, syncHash: false });
        const fresh = state.paperGallery.detail;
        if (fresh?.id === nodeId) {
          fresh.view = keep.view;
          fresh.style = keep.style;
          fresh.showAnswers = keep.showAnswers;
          if (keep.answerOverrides instanceof Map) fresh.answerOverrides = keep.answerOverrides;
          renderPaperDetail();
          pgDetailSetScrollTop(keep.scrollTop);
          syncDetailScrollState(pgDetailScrollEl(fresh));
        }
      }
      await loadPapers();
      if (pgPicker.open && pgPicker.paperId === nodeId) pgPickerSyncCards();
      if (okText) showToast(okText);
      return true;
    } catch (error) {
      showToast(`保存失败：${error.message}`);
      return false;
    } finally {
      state.paperBusy = false;
    }
  }

  async function pgApplyItemAction(action, itemId) {
    const detail = state.paperGallery.detail;
    const node = detail?.node;
    if (!detail || !node || state.space !== 'papers') return;
    // 按题型视图的 ↑↓ 只在当前题型分组内换位（本地组内顺序，不写库、不改试卷原顺序）
    if (detail.view === 'type' && (action === 'up' || action === 'down')) {
      pgMoveDetailTypeItem(detail, itemId, action);
      return;
    }
    const ids = [...(node.ids ?? [])];
    const at = ids.indexOf(itemId);
    if (at < 0) return;
    let next = ids;
    if (action === 'remove') next = ids.filter((id) => id !== itemId);
    else if (action === 'up' || action === 'down') {
      const to = at + (action === 'up' ? -1 : 1);
      if (to < 0 || to >= ids.length) return;
      next = [...ids];
      [next[at], next[to]] = [next[to], next[at]];
    } else return;
    const message = action === 'remove' ? '已从试卷移除该题（题库题目不受影响）' : '已调整题目顺序';
    await pgSavePaperIds(node.id, next, message);
  }

  async function pgHandleAction(action, id = '') {
    if (state.paperBusy) { showToast('正在处理，请稍候'); return; }
    const node = id ? pgNodeById(id) : null;
    if (action === 'add-items') {
      const targetId = id || state.paperGallery.detail?.id || '';
      if (targetId) {
        pgEnterPickMode(targetId);
        pgPickerOpen(targetId);
      }
      return;
    }
    if (action === 'solve-missing') {
      const targetId = id || state.paperGallery.detail?.id || '';
      if (!targetId) return;
      const active = JOB ? JOB.findActive('solve-batch', (task) => task.context?.paperId === targetId || task.job?.paperId === targetId) : null;
      if (active) { JOB.openTaskKey(active.key); return; }
      const paper = pgPaperById(targetId);
      if (!paper) { showToast('试卷不存在'); return; }
      void solveBatchOpenConfirm({ scope: 'paper', paperId: targetId, name: paper.name || '' });
      return;
    }
    if (action === 'refresh') { await loadPaperGallery(); return; }
    if (action === 'import') {
      state.paperBusy = true;
      try {
        const result = await apiJson(`${API_V2}/papers/import-exports`, { method: 'POST', body: {} });
        if (result.ok !== true) throw new Error(result.error || '导入失败');
        await loadPaperGallery();
        showToast(`已导入 ${result.added} 张试卷（跳过 ${result.skipped} 个）`);
      } catch (error) { showToast(`导入失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'new-folder') {
      await pgCreateFolder(state.paperGallery.folder || null);
      return;
    }
    if (action === 'new-subfolder') {
      if (!node || node.type !== 'folder') return;
      await pgCreateFolder(node.id);
      return;
    }
    if (action === 'edit-folder') {
      if (!node || node.type !== 'folder') return;
      const draft = await pgFolderDialog(node, node.parent ?? null);
      if (!draft) return;
      if (!draft.name) { showToast('文件夹名称不能为空'); return; }
      state.paperBusy = true;
      try {
        const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}`, {
          method: 'PATCH', body: { name: draft.name, note: draft.note, color: draft.color }
        });
        if (result.ok !== true) throw new Error(result.error || '保存失败');
        await loadPaperGallery();
        showToast('文件夹已保存');
      } catch (error) { showToast(`保存失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'new-paper') {
      const meta = await pgMetaDialog(null);
      if (!meta) return;
      const createdId = await pgSaveMeta('', meta, state.paperGallery.folder || null);
      if (typeof createdId === 'string' && createdId !== '') {
        await openPaperDetail(createdId, { inline: false });
        pgPickerOpen(createdId);
      }
      return;
    }
    if (action === 'save-cart') {
      if (state.cart.size === 0) { showToast('试题栏还是空的，先勾几道题'); return; }
      const meta = await pgMetaDialog({ name: `试卷 ${new Date().toISOString().slice(0, 10)}`, tags: [] });
      if (!meta) return;
      const ok = await pgSaveMeta('', { ...meta, ids: [...state.cart] }, state.paperGallery.folder || null);
      if (ok) showToast(`已从试题栏建卷（${state.cart.size} 题）`);
      return;
    }
    if (action === 'clean-missing') {
      const detail = state.paperGallery.detail;
      if (!node || !detail || detail.id !== id) return;
      const keep = new Set(detail.items.map((item) => item.id));
      const current = node.ids ?? [];
      const next = current.filter((itemId) => keep.has(itemId));
      if (next.length === current.length) { showToast('没有可清理的缺失题'); return; }
      await pgSavePaperIds(id, next, `已清理 ${current.length - next.length} 道缺失题`);
      return;
    }
    if (action === 'append-cart') {
      if (!node) return;
      const current = node.ids ?? [];
      const extra = [...state.cart].filter((itemId) => !current.includes(itemId));
      if (extra.length === 0) { showToast('试题栏题目都已在这张卷里'); return; }
      await pgSavePaperIds(id, [...current, ...extra], `已追加 ${extra.length} 题（共 ${current.length + extra.length} 题）`);
      return;
    }
    if (action === 'open') { await openPaperDetail(id); return; }
    if (action === 'download') { await pgDownload(id); return; }
    if (action === 'add-all') { await pgAddAllToCart(id); return; }
    if (action === 'edit') {
      if (!node) return;
      if (node.type === 'folder') { await pgHandleAction('edit-folder', id); return; }
      const meta = await pgMetaDialog(node);
      if (meta && await pgSaveMeta(id, meta)) pgSyncOpenDetailNode(id);
      return;
    }
    if (action === 'copy') {
      if (!node) return;
      state.paperBusy = true;
      try {
        const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}/copy`, { method: 'POST', body: {} });
        if (result.ok !== true) throw new Error(result.error || '复制失败');
        if (node.type === 'folder') {
          const rootParent = result.node?.parent ?? null;
          if (rootParent) state.filterTreeExpanded.add(`pgFolder:${rootParent}`);
        }
        await loadPaperGallery();
        const copiedName = result.node?.name ?? '副本';
        showToast(node.type === 'folder'
          ? `已深复制为「${copiedName}」（共 ${result.copied ?? 0} 项）`
          : `已复制为「${copiedName}」`);
      } catch (error) { showToast(`复制失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'move') {
      if (!node) return;
      const target = await askPaperTarget(state.paperGallery.nodes, node.id);
      if (target === null) return;
      if ((node.parent ?? '') === (target ?? '')) { showToast('已经在这个文件夹里了'); return; }
      state.paperBusy = true;
      try {
        const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}`, { method: 'PATCH', body: { parent: target || null } });
        if (result.ok !== true) throw new Error(result.error || '移动失败');
        if (target) pgExpandPaperPath(target);
        await loadPaperGallery();
        pgSyncOpenDetailNode(id);
        const label = target ? (pgNodeById(target)?.name ?? '目标文件夹') : '根目录';
        showToast(`已移动到「${label}」`);
      } catch (error) { showToast(`移动失败：${error.message}`); }
      finally { state.paperBusy = false; }
      return;
    }
    if (action === 'delete') {
      if (!node) return;
      const choice = await pgDeleteDialog(node);
      if (!choice) return;
      if (node.type === 'folder' && choice !== 'keep' && choice !== 'cascade') return;
      if (node.type === 'paper' && choice !== 'paper') return;
      state.paperBusy = true;
      try {
        const cascade = node.type === 'folder' && choice === 'cascade';
        const suffix = cascade ? '?cascade=1' : '';
        const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(id)}${suffix}`, { method: 'DELETE' });
        if (result.ok !== true) throw new Error(result.error || '删除失败');
        if (node.type === 'folder' && state.paperGallery.folder === id) {
          state.paperGallery.folder = node.parent ?? '';
        }
        await loadPaperGallery();
        if (state.paperGallery.detail?.id === id) closePaperDetail();
        showToast(cascade ? `已连同内容一起删除（共 ${result.removedCount ?? 0} 项）` : '已删除');
      } catch (error) { showToast(`删除失败：${error.message}`); }
      finally { state.paperBusy = false; }
    }
  }

  /* -------------------------- 建卷选题抽屉（左侧滑出，与普通页详情并排） -------------------------- */

  /** 局部状态：与题库页 state.filters / state.bank 隔离；不写 state.cart、不写 localStorage。 */
  const pgPicker = {
    open: false,
    paperId: '',
    search: '',
    type: 'all',
    page: 1,
    pageSize: 20,
    pages: 1,
    total: 0,
    items: [],
    texts: {},
    loading: false,
    error: null,
    requestId: 0,
    abort: null,
    searchTimer: 0,
    queue: Promise.resolve()
  };

  function pgPickerNode() {
    const byList = pgPaperById(pgPicker.paperId);
    if (byList) return byList;
    const detail = state.paperGallery.detail;
    return detail && detail.id === pgPicker.paperId ? detail.node : null;
  }

  function pgPickerInPaper() {
    const node = pgPickerNode();
    return new Set((node?.ids ?? []).filter(Boolean));
  }

  function pgPickerContext() {
    return { texts: pgPicker.texts, cart: new Set(), answerOverrides: new Map(), showAnswers: false };
  }

  function pgPickerCardHtml(item) {
    const id = escapeHtml(item.id);
    const inPaper = pgPickerInPaper().has(item.id);
    let body = '';
    try { body = renderQuestionBody(item, null, false, pgPickerContext()); }
    catch { body = `<div class="q-card-excerpt">${escapeHtml(item.excerpt || '（片段为空）')}</div>`; }
    return `<article class="q-card pg-pick-card${inPaper ? ' is-in-paper' : ''}" data-pick-card="${id}">
      <div class="q-card-main">
        <div class="q-card-head">
          <span class="q-card-id">${id}</span>
          ${renderQuestionTypeChip(item)}
          <span class="q-card-actions">
            <button class="q-edit q-pick${inPaper ? ' is-in' : ''}" type="button" data-pg-pick="${id}" aria-pressed="${inPaper}" title="${inPaper ? '从本卷移出（不删题库）' : '加入本卷'}">${inPaper ? '移出试卷' : '加入试卷'}</button>
          </span>
        </div>
        ${renderQuestionMeta(item, pgPickerContext())}
        ${body}
        ${item.source ? `<div class="q-card-source">来源：${escapeHtml(item.source)}</div>` : ''}
      </div>
    </article>`;
  }

  function pgPickerQuery() {
    const params = new URLSearchParams();
    if (pgPicker.search.trim() !== '') params.set('q', pgPicker.search.trim());
    if (pgPicker.type !== 'all') params.set('types', pgPicker.type);
    params.set('page', String(pgPicker.page));
    params.set('pageSize', String(pgPicker.pageSize));
    return params.toString();
  }

  /** 页码按钮序列：总页数≤7 全列；否则首尾恒显 + 当前页邻域，间断处用省略号。 */
  function pgPickerPageWindow() {
    const page = pgPicker.page;
    const pages = pgPicker.pages;
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    if (page <= 4) return [1, 2, 3, 4, 5, '…', pages];
    if (page >= pages - 3) return [1, '…', pages - 4, pages - 3, pages - 2, pages - 1, pages];
    return [1, '…', page - 1, page, page + 1, '…', pages];
  }

  function pgPickerJumpError(message) {
    const err = $('#pg-pick-jump-err');
    if (err) {
      err.hidden = !message;
      err.textContent = message || '';
    }
    const input = $('#pg-pick-jump');
    if (input) input.classList.toggle('is-invalid', Boolean(message));
  }

  function pgPickerGoPage(next) {
    if (pgPicker.loading) return;
    const target = Math.max(1, Math.min(pgPicker.pages, Math.trunc(Number(next)) || 1));
    if (target === pgPicker.page) return;
    pgPicker.page = target;
    pgPickerJumpError('');
    const list = $('#pg-pick-list');
    if (list) list.scrollTop = 0;
    void pgPickerLoad();
  }

  /** 页码输入跳转：仅接受 1–pages 的纯数字整数，空值/非数字/越界给出行内校验提示，不发起请求。 */
  function pgPickerJump() {
    const input = $('#pg-pick-jump');
    if (!input || pgPicker.loading) return;
    const raw = input.value.trim();
    if (raw === '') {
      pgPickerJumpError('请输入要跳转的页码');
      input.focus();
      return;
    }
    if (!/^\d+$/.test(raw)) {
      pgPickerJumpError('页码须为整数数字');
      input.focus();
      input.select();
      return;
    }
    const target = Number(raw);
    if (!Number.isSafeInteger(target) || target < 1 || target > pgPicker.pages) {
      pgPickerJumpError(`页码超出范围，请输入 1–${pgPicker.pages} 之间的页码`);
      input.focus();
      input.select();
      return;
    }
    pgPickerJumpError('');
    if (target === pgPicker.page) {
      input.value = '';
      return;
    }
    pgPicker.page = target;
    input.value = '';
    const list = $('#pg-pick-list');
    if (list) list.scrollTop = 0;
    void pgPickerLoad();
  }

  function pgPickerSyncSub() {
    const sub = $('#pg-pick-sub');
    if (!sub) return;
    const node = pgPickerNode();
    sub.textContent = node ? `「${node.name}」 · 卷内 ${(node.ids ?? []).length} 题` : '';
  }

  function pgPickerSyncCards() {
    const list = $('#pg-pick-list');
    if (list) {
      const inPaper = pgPickerInPaper();
      list.querySelectorAll('[data-pick-card]').forEach((card) => {
        const on = inPaper.has(card.dataset.pickCard ?? '');
        card.classList.toggle('is-in-paper', on);
        const btn = card.querySelector('[data-pg-pick]');
        if (!btn) return;
        btn.classList.toggle('is-in', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.title = on ? '从本卷移出（不删题库）' : '加入本卷';
        btn.textContent = on ? '移出试卷' : '加入试卷';
      });
    }
    pgPickerSyncSub();
  }

  function pgPickerRender() {
    const sheet = $('#pg-pick-sheet');
    if (!sheet) return;
    const search = $('#pg-pick-search');
    if (search && document.activeElement !== search && search.value !== pgPicker.search) search.value = pgPicker.search;
    const typeSel = $('#pg-pick-type');
    if (typeSel && typeSel.value !== pgPicker.type) typeSel.value = pgPicker.type;
    const info = $('#pg-pick-info');
    if (info) {
      const q = pgPicker.search.trim();
      info.textContent = pgPicker.loading ? '正在读取题库…'
        : (pgPicker.error ? '读取失败' : `共 ${pgPicker.total} 题${q ? ` · 搜索「${q}」` : ''}`);
    }
    const busy = pgPicker.loading || Boolean(pgPicker.error);
    const setDisabled = (selector, disabled) => {
      document.querySelectorAll(`#pg-pick-sheet ${selector}`).forEach((btn) => { btn.disabled = disabled; });
    };
    setDisabled('[data-pick-page="first"], [data-pick-page="prev"]', busy || pgPicker.page <= 1);
    setDisabled('[data-pick-page="next"], [data-pick-page="last"]', busy || pgPicker.page >= pgPicker.pages);
    const nums = $('#pg-pick-pagenums');
    if (nums) {
      nums.innerHTML = pgPickerPageWindow().map((entry) => {
        if (entry === '…') return '<span class="pg-pick-ellipsis" aria-hidden="true">…</span>';
        const active = entry === pgPicker.page;
        return `<button type="button" class="pg-pick-pagenum${active ? ' is-active' : ''}" data-pick-pagenum="${entry}"${active ? ' aria-current="page"' : ''}${busy ? ' disabled' : ''}>${entry}</button>`;
      }).join('');
    }
    const pageInfo = $('#pg-pick-pageinfo');
    if (pageInfo) pageInfo.textContent = `共 ${pgPicker.total} 题 · 共 ${pgPicker.pages} 页 · 第 ${pgPicker.page} 页`;
    const jump = $('#pg-pick-jump');
    if (jump) {
      jump.max = String(pgPicker.pages);
      jump.disabled = busy;
    }
    const jumpBtn = document.querySelector('#pg-pick-sheet [data-pick-jump]');
    if (jumpBtn) jumpBtn.disabled = busy;
    pgPickerSyncSub();
    const list = $('#pg-pick-list');
    if (!list) return;
    if (pgPicker.loading) {
      list.innerHTML = '<div class="bank-loading"><span></span><span></span><span></span><strong>正在读取题库…</strong></div>';
      return;
    }
    if (pgPicker.error) {
      list.innerHTML = `<div class="bank-error"><strong>题库读取失败</strong><p>${escapeHtml(pgPicker.error)}</p><button class="btn btn--ghost btn--sm" type="button" data-pick-retry>重试</button></div>`;
      return;
    }
    if (pgPicker.items.length === 0) {
      list.innerHTML = '<div class="bank-empty"><strong>没有匹配的题目</strong><p>调整关键词或题型后再试。</p></div>';
      return;
    }
    list.innerHTML = pgPicker.items.map(pgPickerCardHtml).join('');
  }

  async function pgPickerLoad() {
    if (!pgPicker.open) return;
    const seq = ++pgPicker.requestId;
    pgPicker.abort?.abort();
    pgPicker.abort = new AbortController();
    pgPicker.loading = true;
    pgPicker.error = null;
    pgPickerJumpError('');
    const requestedPage = pgPicker.page;
    pgPickerRender();
    try {
      const result = await bankJsonWithTimeout(`${API_V2}/items?${pgPickerQuery()}`, { signal: pgPicker.abort.signal });
      if (seq !== pgPicker.requestId) return;
      if (result.ok !== true) throw new Error(result.message || '题库读取失败');
      const items = Array.isArray(result.items) ? result.items : [];
      const texts = await fetchItemTexts(items.map((item) => item.id));
      if (seq !== pgPicker.requestId) return;
      pgPicker.items = items;
      pgPicker.total = Number(result.total) || 0;
      pgPicker.pages = Math.max(1, Number(result.pages) || 1);
      pgPicker.page = Math.min(pgPicker.pages, Math.max(1, Number(result.page) || requestedPage));
      pgPicker.texts = texts.texts && typeof texts.texts === 'object' ? texts.texts : {};
      pgPicker.loading = false;
      const listEl = $('#pg-pick-list');
      if (listEl) listEl.scrollTop = 0;
      pgPickerRender();
    } catch (error) {
      if (seq !== pgPicker.requestId || error?.name === 'AbortError') return;
      pgPicker.loading = false;
      pgPicker.items = [];
      pgPicker.total = 0;
      pgPicker.page = 1;
      pgPicker.pages = 1;
      pgPicker.texts = {};
      pgPicker.error = `题库读取失败：${error?.message ?? error}`;
      pgPickerRender();
    }
  }

  /** 面板定位对齐书架页左缘（单页布局不再有左栏），宽度上限 480，不遮挡右侧内容。 */
  /** 选题抽屉改由 §39 样式表定位（桌面左侧固定宽、窄屏全宽覆盖），这里清掉旧版对齐左栏写入的内联定位。 */
  function pgPickerPosition() {
    const sheet = $('#pg-pick-sheet');
    if (!sheet) return;
    sheet.style.left = '';
    sheet.style.top = '';
    sheet.style.width = '';
    sheet.style.height = '';
    sheet.style.bottom = '';
  }

  /**
   * 进入选题前，把试卷详情从底部抽屉（inline）切到普通整页详情（#pg-page-detail），
   * 让右侧详情与左侧选题抽屉并排、互不遮挡；沿用已加载的数据，只切形态并保留滚动位置。
   */
  function pgEnterPickMode(paperId) {
    const detail = state.paperGallery.detail;
    if (!detail || detail.id !== paperId || detail.inline !== true) return;
    const scrollTop = pgDetailScrollTop();
    detail.inline = false;
    showPaperDetailView();
    renderPaperDetail();
    if (scrollTop > 0) pgDetailSetScrollTop(scrollTop);
    const viewport = $('#viewport');
    if (viewport) viewport.scrollTop = 0;
  }

  function pgPickerOpen(paperId) {
    const node = pgPaperById(paperId) ?? (state.paperGallery.detail?.id === paperId ? state.paperGallery.detail.node : null);
    if (!node) { showToast('试卷不存在'); return; }
    const sheet = $('#pg-pick-sheet');
    if (!sheet) return;
    window.clearTimeout(pgPicker.searchTimer);
    document.documentElement.classList.add('pg-pick-open');
    pgPicker.open = true;
    pgPicker.paperId = node.id;
    pgPicker.search = '';
    pgPicker.type = 'all';
    pgPicker.page = 1;
    pgPicker.pages = 1;
    pgPicker.total = 0;
    pgPicker.items = [];
    pgPicker.texts = {};
    pgPicker.error = null;
    pgPicker.loading = true;
    const search = $('#pg-pick-search');
    if (search) search.value = '';
    const typeSel = $('#pg-pick-type');
    if (typeSel) typeSel.value = 'all';
    const jump = $('#pg-pick-jump');
    if (jump) jump.value = '';
    pgPickerJumpError('');
    sheet.hidden = false;
    sheet.setAttribute('aria-hidden', 'false');
    pgPickerPosition();
    void sheet.offsetWidth;
    sheet.classList.add('is-open');
    pgPickerRender();
    void pgPickerLoad();
    search?.focus();
  }

  function pgPickerClose() {
    if (!pgPicker.open) return;
    pgPicker.open = false;
    document.documentElement.classList.remove('pg-pick-open');
    window.clearTimeout(pgPicker.searchTimer);
    pgPicker.abort?.abort();
    pgPicker.requestId += 1;
    const sheet = $('#pg-pick-sheet');
    if (!sheet) return;
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    window.setTimeout(() => { if (!pgPicker.open) sheet.hidden = true; }, 230);
    // 关闭后把焦点还给普通页详情的「添加题目」入口（下一帧再判断，避免返回列表等流程中被抢焦）
    window.requestAnimationFrame(() => {
      if (pgPicker.open || state.space !== 'papers') return;
      const trigger = document.querySelector('#pg-page-detail:not([hidden]) [data-pg-action="add-items"]');
      if (trigger && trigger.offsetParent !== null) trigger.focus({ preventScroll: true });
    });
  }

  /** 加入/移出当前卷：串行队列，先本地乐观更新再 PATCH，失败回滚。不写试题栏。 */
  function pgPickerToggle(itemId) {
    if (!pgPicker.open || !itemId) return pgPicker.queue;
    const paperId = pgPicker.paperId;
    pgPicker.queue = pgPicker.queue.then(async () => {
      if (!pgPicker.open || pgPicker.paperId !== paperId) return;
      const node = pgPickerNode();
      if (!node) return;
      const before = Array.isArray(node.ids) ? [...node.ids] : [];
      const exists = before.includes(itemId);
      const next = exists ? before.filter((id) => id !== itemId) : [...before, itemId];
      node.ids = next;
      pgPickerSyncCards();
      try {
        const result = await apiJson(`${API_V2}/papers/nodes/${encodeURIComponent(paperId)}`, {
          method: 'PATCH', body: { ids: next }
        });
        if (result.ok !== true) throw new Error(result.error || result.message || '保存失败');
        if (result.node && typeof result.node === 'object') Object.assign(node, result.node, { ids: next });
        await loadPapers();
        const detail = state.paperGallery.detail;
        if (detail?.id === paperId) {
          const keep = {
            view: detail.view === 'type' ? 'type' : 'order',
            style: detail.style === 'simple' ? 'simple' : 'full',
            showAnswers: detail.showAnswers === true,
            answerOverrides: detail.answerOverrides,
            scrollTop: pgDetailScrollTop()
          };
          await openPaperDetail(paperId, { inline: detail.inline === true, syncHash: false });
          const fresh = state.paperGallery.detail;
          if (fresh?.id === paperId) {
            fresh.view = keep.view;
            fresh.style = keep.style;
            fresh.showAnswers = keep.showAnswers;
            if (keep.answerOverrides instanceof Map) fresh.answerOverrides = keep.answerOverrides;
            renderPaperDetail();
            pgDetailSetScrollTop(keep.scrollTop);
            syncDetailScrollState(pgDetailScrollEl(fresh));
          }
        }
      } catch (error) {
        node.ids = before;
        showToast(`保存失败：${error?.message ?? error}`);
      } finally {
        pgPickerSyncCards();
      }
    }).catch(() => {});
    return pgPicker.queue;
  }

  function initPgPicker() {
    const sheet = $('#pg-pick-sheet');
    if (!sheet) return;
    sheet.addEventListener('click', (event) => {
      if (event.target.closest('[data-pick-close]')) { pgPickerClose(); return; }
      if (event.target.closest('[data-pick-retry]')) { void pgPickerLoad(); return; }
      if (event.target.closest('[data-pick-jump]')) { pgPickerJump(); return; }
      const pageNum = event.target.closest('[data-pick-pagenum]');
      if (pageNum) {
        if (pageNum.disabled || pageNum.classList.contains('is-active')) return;
        pgPickerGoPage(pageNum.dataset.pickPagenum);
        return;
      }
      const pageBtn = event.target.closest('[data-pick-page]');
      if (pageBtn) {
        if (pageBtn.disabled) return;
        const kind = pageBtn.dataset.pickPage;
        const nextPage = kind === 'first' ? 1
          : kind === 'last' ? pgPicker.pages
            : pgPicker.page + (kind === 'prev' ? -1 : 1);
        pgPickerGoPage(nextPage);
        return;
      }
      const pick = event.target.closest('[data-pg-pick]');
      if (pick) {
        event.preventDefault();
        event.stopPropagation();
        pgPickerToggle(pick.dataset.pgPick ?? '');
      }
    });
    sheet.addEventListener('input', (event) => {
      if (event.target.id === 'pg-pick-jump') {
        if (!$('#pg-pick-jump-err')?.hidden) pgPickerJumpError('');
        return;
      }
      if (event.target.id !== 'pg-pick-search') return;
      const value = event.target.value;
      window.clearTimeout(pgPicker.searchTimer);
      pgPicker.searchTimer = window.setTimeout(() => {
        if (!pgPicker.open) return;
        pgPicker.search = value;
        pgPicker.page = 1;
        pgPickerJumpError('');
        void pgPickerLoad();
      }, 250);
    });
    sheet.addEventListener('keydown', (event) => {
      if (event.target.id !== 'pg-pick-jump') return;
      if (event.key === 'Enter') {
        event.preventDefault();
        pgPickerJump();
      }
    });
    sheet.addEventListener('change', (event) => {
      if (event.target.id !== 'pg-pick-type') return;
      pgPicker.type = ['all', '选择题', '计算题', '实验题'].includes(event.target.value) ? event.target.value : 'all';
      pgPicker.page = 1;
      pgPickerJumpError('');
      void pgPickerLoad();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !pgPicker.open) return;
      if (document.querySelector('.pg-modal-overlay, .paper-move-overlay')) return;
      event.preventDefault();
      pgPickerClose();
    });
    window.addEventListener('resize', () => { if (pgPicker.open) pgPickerPosition(); });
  }

  /* -------------------------- 试卷详情 -------------------------- */

  async function openPaperDetail(id, options = {}) {
    const node = pgPaperById(id);
    if (!node) { showToast('试卷不存在'); return; }
    clearDetailPreviewTimer();
    hideTrayPreview();
    closeDetailMenus();
    if (pgPicker.open && pgPicker.paperId !== node.id) pgPickerClose();
    // 书架与列表都走两栏右栏试卷列表 + 页内抽屉详情，独立详情页仅保留为兼容回退。
    const useInline = options.inline !== undefined ? options.inline === true : true;
    const detail = state.paperGallery.detail = {
      id: node.id, node, items: [], texts: {}, loading: true, error: null,
      showAnswers: false, answerOverrides: new Map(), inline: useInline,
      /** 显示样式：'full' 完整题卡（默认）| 'simple' 简化列表；仅本机偏好，不写 papers.json。 */
      style: pgDetailStylePref(),
      /** 详情视图：默认按 node.ids 原顺序平铺；'type' 仅改变查看分组（不写库、不改变导出顺序）。 */
      view: 'order'
    };
    if (useInline) showPaperGalleryListView();
    else showPaperDetailView();
    renderPaperDetail();
    const ids = (node.ids ?? []).filter(Boolean);
    if (ids.length === 0) {
      detail.loading = false;
      renderPaperDetail();
      void solveBatchAdoptActiveForPaper(detail.id);
      if (options.syncHash !== false) syncManageHash('papers');
      return;
    }
    const seq = (state.paperGallery._detailSeq = (state.paperGallery._detailSeq ?? 0) + 1);
    try {
      const query = new URLSearchParams({ ids: ids.join(','), page: '1', pageSize: String(Math.max(ids.length, 50)) });
      const [itemsResult, textsResult] = await Promise.all([
        bankJsonWithTimeout(`${API_PREFIX}/items?${query}`),
        fetchItemTexts(ids)
      ]);
      // 快速连点两张卷时丢弃过期响应，避免旧数据覆盖新详情。
      if (state.paperGallery.detail !== detail || state.paperGallery._detailSeq !== seq) return;
      const order = new Map(ids.map((value, index) => [value, index]));
      const items = Array.isArray(itemsResult.items) ? itemsResult.items : [];
      items.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
      detail.items = items;
      detail.texts = textsResult.texts && typeof textsResult.texts === 'object' ? textsResult.texts : {};
      if (textsResult.ok !== true) detail.error = textsResult.message || '题卡原文未取到，部分题目可能只显示片段';
    } catch (error) {
      if (state.paperGallery.detail !== detail || state.paperGallery._detailSeq !== seq) return;
      detail.error = error?.message ?? String(error);
    } finally {
      detail.loading = false;
    }
    if (state.paperGallery.detail !== detail || state.paperGallery._detailSeq !== seq) return;
    renderPaperDetail();
    void solveBatchAdoptActiveForPaper(detail.id);
    if (options.syncHash !== false) syncManageHash('papers');
    {
      const statsIds = detail.items.map((item) => item.id).filter((id) => !questionStats.has(id));
      void ensureQuestionStats(statsIds).then((changed) => {
        if (!changed || state.paperGallery.detail !== detail) return;
        const readyIds = statsIds.filter((id) => questionStats.has(id));
        if (readyIds.length > 0) refreshPaperDetailCards(readyIds);
      });
    }
  }

  function showPaperDetailView() {
    const list = $('#pg-page-list');
    const detail = $('#pg-page-detail');
    if (list) list.hidden = true;
    if (detail) detail.hidden = false;
  }
  function showPaperGalleryListView() {
    const list = $('#pg-page-list');
    const detail = $('#pg-page-detail');
    if (detail) detail.hidden = true;
    if (list) list.hidden = false;
  }

  function paperDetailCtx() {
    const detail = state.paperGallery.detail;
    return {
      texts: detail?.texts ?? {},
      cart: state.cart,
      answerOverrides: detail?.answerOverrides ?? new Map(),
      showAnswers: Boolean(detail?.showAnswers)
    };
  }

  /**
   * 试题预览「按题型」模式的固定分组与组内排序：
   * - 分组固定顺序：选择题 → 填空题（实验题）→ 计算题（其他题兜底）；
   * - 默认（原顺序）视图读 node.ids（可上移/下移/移除，写库）；
   * - 按题型视图的组内顺序单独存本地（不 PATCH、不改 node.ids、不影响导出顺序），
   *   同组内 ↑↓ 只换本组题目的先后；未排过的新题按 node.ids 相对顺序补位，缺失/移除题自动剔除。
   */
  const PG_DETAIL_TYPE_GROUPS = [
    { key: 'choice', label: '选择题' },
    { key: 'blank', label: '填空题（实验题）' },
    { key: 'calc', label: '计算题' },
    { key: 'other', label: '其他题' }
  ];
  const PG_DETAIL_TYPE_ORDER_KEY = 'physics-bank-v2.paper.typeOrder.v1';
  /** 详情显示样式偏好（仅本机界面偏好，不写 papers.json）：'full' 完整显示 | 'simple' 简化列表。 */
  const PG_DETAIL_STYLE_KEY = 'physics-bank-v2.paper.detailStyle.v1';

  function pgDetailStylePref() {
    try {
      const raw = localStorage.getItem(PG_DETAIL_STYLE_KEY);
      return raw === 'simple' ? 'simple' : 'full';
    } catch { return 'full'; }
  }

  function pgSaveDetailStylePref(style) {
    try { localStorage.setItem(PG_DETAIL_STYLE_KEY, style === 'simple' ? 'simple' : 'full'); } catch { /* ignore */ }
  }

  function pgDetailScrollEl(detail = state.paperGallery?.detail) {
    if (!detail) return null;
    return detail.inline === false ? $('#pg-detail-scroll') : $('#pg-detail-inline-scroll');
  }

  function pgDetailScrollTop() {
    return pgDetailScrollEl()?.scrollTop ?? 0;
  }

  function pgDetailSetScrollTop(value) {
    const el = pgDetailScrollEl();
    if (el) el.scrollTop = Math.max(0, Number(value) || 0);
  }

  /** 顶栏在滚动后显示单行试卷名（替代面包屑），滚回顶部恢复面包屑。 */
  function syncDetailScrollState(scrollEl) {
    if (!scrollEl) return;
    const host = scrollEl.closest('.pg-detail-pane-body, .pg-page');
    if (!host) return;
    const scrolled = scrollEl.scrollTop > 36;
    const compact = host.querySelector('.pg-detail-compact-title');
    const crumb = host.querySelector('.pg-detail-crumb');
    if (compact) compact.hidden = !scrolled;
    if (crumb) crumb.hidden = scrolled;
    scrollEl.classList.toggle('is-scrolled', scrolled);
  }

  function pgDetailTypeKey(type) {
    const value = String(type ?? '').trim();
    if (value === '选择题') return 'choice';
    if (value === '填空题' || value === '实验题') return 'blank';
    if (value === '计算题') return 'calc';
    return 'other';
  }

  function pgDetailTypeOrderStore() {
    try {
      const raw = localStorage.getItem(PG_DETAIL_TYPE_ORDER_KEY);
      const data = raw ? JSON.parse(raw) : null;
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch { return {}; }
  }

  function pgDetailTypeGroupOrder(paperId, groupKey) {
    const saved = pgDetailTypeOrderStore()?.[paperId]?.[groupKey];
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [];
  }

  function pgSaveDetailTypeGroupOrder(paperId, groupKey, ids) {
    const store = pgDetailTypeOrderStore();
    const paper = store[paperId] && typeof store[paperId] === 'object' ? { ...store[paperId] } : {};
    paper[groupKey] = ids;
    store[paperId] = paper;
    try { localStorage.setItem(PG_DETAIL_TYPE_ORDER_KEY, JSON.stringify(store)); } catch { /* ignore */ }
  }

  /** 指定题型分组内当前生效的题卡序列（已合并本地组内排序与 node.ids）。 */
  function pgDetailTypeGroupItems(detail, groupKey) {
    const ids = (detail?.node?.ids ?? []).filter(Boolean);
    const byId = new Map((detail?.items ?? []).map((item) => [item.id, item]));
    const members = ids.filter((id) => byId.has(id) && pgDetailTypeKey(byId.get(id).type) === groupKey);
    const hint = pgDetailTypeGroupOrder(detail?.node?.id ?? '', groupKey).filter((id) => members.includes(id));
    const seen = new Set(hint);
    return [...hint, ...members.filter((id) => !seen.has(id))].map((id) => byId.get(id));
  }

  /** 按固定顺序返回非空题型分组：[{ key, label, items }] */
  function pgDetailTypeGroups(detail) {
    return PG_DETAIL_TYPE_GROUPS
      .map((group) => ({ ...group, items: pgDetailTypeGroupItems(detail, group.key) }))
      .filter((group) => group.items.length > 0);
  }

  /** 题型视图组内 ↑↓：仅交换同组相邻两题，写本地组内顺序并即时重绘（不写库）。 */
  function pgMoveDetailTypeItem(detail, itemId, action) {
    if (!detail || !detail.node) return;
    const current = (detail.items ?? []).find((item) => item.id === itemId);
    if (!current) return;
    const groupKey = pgDetailTypeKey(current.type);
    const list = pgDetailTypeGroupItems(detail, groupKey).map((item) => item.id);
    const at = list.indexOf(itemId);
    const to = at + (action === 'up' ? -1 : 1);
    if (at < 0 || to < 0 || to >= list.length) return;
    const next = [...list];
    [next[at], next[to]] = [next[to], next[at]];
    pgSaveDetailTypeGroupOrder(detail.node.id, groupKey, next);
    renderPaperDetail();
    showToast('已调整该题型内题目顺序（不改动试卷原顺序）');
  }

  /**
   * 简化列表拖拽落点：原顺序模式写 node.ids（PATCH，失败回滚）；按题型模式只写本地组内顺序。
   * before=true 插到 target 之前，否则插到 target 之后。
   */
  function pgMoveSimpleItem(fromId, targetId, before) {
    const detail = state.paperGallery.detail;
    if (!detail || !detail.node || detail.style !== 'simple') return;
    if (!fromId || !targetId || fromId === targetId) return;
    const fromItem = (detail.items ?? []).find((item) => item.id === fromId);
    const targetItem = (detail.items ?? []).find((item) => item.id === targetId);
    if (!fromItem || !targetItem) return;
    if (detail.view === 'type') {
      const groupKey = pgDetailTypeKey(fromItem.type);
      if (pgDetailTypeKey(targetItem.type) !== groupKey) return;
      const current = pgDetailTypeGroupItems(detail, groupKey).map((item) => item.id);
      const rest = current.filter((id) => id !== fromId);
      const at = rest.indexOf(targetId);
      if (at < 0) return;
      const insertAt = before ? at : at + 1;
      const next = [...rest.slice(0, insertAt), fromId, ...rest.slice(insertAt)];
      if (next.join('|') === current.join('|')) return;
      pgSaveDetailTypeGroupOrder(detail.node.id, groupKey, next);
      hideTrayPreview();
      renderPaperDetail();
      showToast('已调整该题型内题目顺序（不改动试卷原顺序）');
      return;
    }
    const ids = [...(detail.node.ids ?? [])];
    if (!ids.includes(fromId) || !ids.includes(targetId)) return;
    const rest = ids.filter((id) => id !== fromId);
    const at = rest.indexOf(targetId);
    if (at < 0) return;
    const insertAt = before ? at : at + 1;
    const next = [...rest.slice(0, insertAt), fromId, ...rest.slice(insertAt)];
    if (next.join('|') === ids.join('|')) return;
    const prevIds = ids;
    const prevItems = [...detail.items];
    const byId = new Map(detail.items.map((item) => [item.id, item]));
    detail.node.ids = next;
    detail.items = next.map((id) => byId.get(id)).filter(Boolean);
    hideTrayPreview();
    renderPaperDetail();
    void (async () => {
      const ok = await pgSavePaperIds(detail.node.id, next, '已调整题目顺序');
      if (!ok && state.paperGallery.detail === detail) {
        detail.node.ids = prevIds;
        detail.items = prevItems;
        renderPaperDetail();
      }
    })();
  }

  /** 详情页操作条（依赖 state.cart）：两层结构 + 更多菜单；局部刷新只替换这一块。 */
  function pgDetailActionsHtml(detail, node) {
    const idCount = (node.ids ?? []).length;
    const missingCount = detail.loading ? 0 : Math.max(0, idCount - detail.items.length);
    const view = detail.view === 'type' ? 'type' : 'order';
    const style = detail.style === 'simple' ? 'simple' : 'full';
    const ids = Array.isArray(node.ids) ? node.ids : [];
    const idSet = new Set(ids);
    const cartIds = [...state.cart];
    const cartExtra = cartIds.filter((itemId) => !idSet.has(itemId)).length;
    const allInCart = ids.length > 0 && ids.every((itemId) => state.cart.has(itemId));
    const addAllDisabled = ids.length === 0 || allInCart;
    const addAllLabel = allInCart ? '已全部在试题栏' : '全部加入试题栏';
    const addAllTitle = ids.length === 0 ? '试卷还没有题目' : allInCart ? '本卷题目已全部在试题栏' : '把本卷全部题目加入试题栏（不删除已有题目）';
    const appendDisabled = cartExtra === 0;
    const appendTitle = state.cart.size === 0 ? '试题栏为空' : cartExtra === 0 ? '试题栏题目都已在这张卷里' : `把试题栏里尚未在本卷的 ${cartExtra} 道题追加到卷末`;
    const escId = escapeHtml(node.id);
    const detailWritable = pb4NodeWritable(node);
    const detailCopyLabel = pb4Scoped() && !detailWritable ? '复制到我的试卷' : '复制试卷';
    const activeBatch = JOB ? JOB.findActive('solve-batch', (task) => task.context?.paperId === node.id || task.job?.paperId === node.id) : null;
    const texts = detail.texts ?? {};
    const missingAnalysis = detail.loading ? 0 : (detail.items ?? []).filter((item) => !questionHasAnalysis(item, { texts })).length;
    const solveBatchHtml = activeBatch
      ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="solve-missing" data-pg-id="${escId}" title="查看 AI批量求解进度">AI批量求解中 ${escapeHtml(solveBatchTaskProgress(activeBatch))}</button>`
      : (!detail.loading && missingAnalysis > 0
        ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="solve-missing" data-pg-id="${escId}" title="对缺解析的 ${missingAnalysis} 道题调用 AI 求解并自动写回"><svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg>AI批量求解 ${missingAnalysis}</button>`
        : '');
    return `
      <div class="pg-da-row pg-da-row--main">
        <div class="pg-da-group">
          ${typeof window.__pb4PublishBtnHtml === 'function' ? window.__pb4PublishBtnHtml(node) : ''}
          ${typeof window.PB4PaperFavBtnHtml === 'function' ? window.PB4PaperFavBtnHtml(node, 'text') : ''}
          <button class="btn btn--primary btn--sm" type="button" data-pg-action="download" data-pg-id="${escId}" title="下载整卷（工程 + PDF）">下载整卷</button>
          ${detailWritable ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="add-items" data-pg-id="${escId}" title="从题库选题加入本卷，不写入试题栏">＋ 添加题目</button>` : ''}
          ${solveBatchHtml}
          <div class="pg-da-menu">
            <button class="btn btn--ghost btn--sm pg-da-menu-btn" type="button" data-pg-menu-toggle="cart" aria-haspopup="menu" aria-expanded="false">加入试题栏 <span aria-hidden="true">▾</span></button>
            <div class="pg-da-menu-panel pg-da-menu-panel--left" data-pg-menu-panel="cart" role="menu" hidden>
              <button class="pg-da-menu-item" type="button" role="menuitem" data-pg-action="add-all" data-pg-id="${escId}"${addAllDisabled ? ' disabled' : ''} title="${escapeHtml(addAllTitle)}">${addAllLabel}</button>
              <button class="pg-da-menu-item" type="button" role="menuitem" data-pg-action="append-cart" data-pg-id="${escId}"${appendDisabled ? ' disabled' : ''} title="${escapeHtml(appendTitle)}">从试题栏追加题目（${cartExtra}）</button>
            </div>
          </div>
          ${detailWritable ? `<button class="btn btn--ghost btn--sm" type="button" data-pg-action="edit" data-pg-id="${escId}" title="编辑试卷信息">试卷信息</button>` : ''}
        </div>
        <div class="pg-da-menu pg-da-menu--right">
          <button class="btn btn--ghost btn--sm pg-da-menu-btn" type="button" data-pg-menu-toggle="more" aria-haspopup="menu" aria-expanded="false">更多 <span aria-hidden="true">▾</span></button>
          <div class="pg-da-menu-panel" data-pg-menu-panel="more" role="menu" hidden>
            <button class="pg-da-menu-item" type="button" role="menuitem" data-pg-action="copy" data-pg-id="${escId}">${detailCopyLabel}</button>
            ${detailWritable ? `<button class="pg-da-menu-item" type="button" role="menuitem" data-pg-action="move" data-pg-id="${escId}">移动到文件夹</button>` : ''}
            ${detailWritable && !detail.loading && missingCount > 0 ? `<button class="pg-da-menu-item" type="button" role="menuitem" data-pg-action="clean-missing" data-pg-id="${escId}" title="从试卷中移除题库里已不存在的题号">清理缺失题（${missingCount}）</button>` : ''}
            <button class="pg-da-menu-item" type="button" role="menuitem" disabled title="分析试卷接口预留">分析试卷</button>
            ${detailWritable ? `<button class="pg-da-menu-item pg-da-menu-item--danger" type="button" role="menuitem" data-pg-action="delete" data-pg-id="${escId}">删除试卷</button>` : ''}
          </div>
        </div>
      </div>
      <div class="pg-da-row pg-da-row--view">
        <span class="segmented pg-seg" role="group" aria-label="排序方式">
          <button type="button" class="${view === 'order' ? 'is-active' : ''}" data-pg-detail-view="order" aria-pressed="${view === 'order'}">原顺序</button>
          <button type="button" class="${view === 'type' ? 'is-active' : ''}" data-pg-detail-view="type" aria-pressed="${view === 'type'}">按题型</button>
        </span>
        <span class="segmented pg-seg" role="group" aria-label="显示样式">
          <button type="button" class="${style === 'full' ? 'is-active' : ''}" data-pg-detail-style="full" aria-pressed="${style === 'full'}">完整显示</button>
          <button type="button" class="${style === 'simple' ? 'is-active' : ''}" data-pg-detail-style="simple" aria-pressed="${style === 'simple'}">简化列表</button>
        </span>
        <label class="pg-answers"><input type="checkbox" data-pg-detail-answers ${detail.showAnswers ? 'checked' : ''}><span>显示答案/解析</span></label>
      </div>`;
  }

  /** 只刷新当前详情页的操作条（试题栏成员 / 数量），不动题卡列表；成员未变时跳过。 */
  function syncPaperDetailActions() {
    const detail = state.paperGallery.detail;
    if (!detail || !detail.node) return;
    const holder = detail.inline ? $('#pg-detail-inline-actions') : $('#pg-detail-actions');
    if (!holder) return;
    const key = [...state.cart].join('|');
    if (holder.dataset.cartKey === key) return;
    holder.innerHTML = pgDetailActionsHtml(detail, detail.node);
    holder.dataset.cartKey = key;
  }

  /** 当前详情对应试卷节点被改名/移动/保存后，同步右栏头部与操作条。 */
  function pgSyncOpenDetailNode(id) {
    const detail = state.paperGallery.detail;
    if (!detail || detail.id !== id) return;
    const fresh = pgNodeById(id);
    if (!fresh) return;
    detail.node = fresh;
    renderPaperDetail();
  }

  function closeDetailMenus() {
    document.querySelectorAll('.pg-da-menu-panel').forEach((panel) => { panel.hidden = true; });
    document.querySelectorAll('[data-pg-menu-toggle]').forEach((button) => { button.setAttribute('aria-expanded', 'false'); });
  }

  /** 详情菜单被重新渲染/切页时清掉悬停预览计时器。 */
  function clearDetailPreviewTimer() {
    if (detailPreviewTimer) { window.clearTimeout(detailPreviewTimer); detailPreviewTimer = 0; }
    detailPreviewId = '';
  }

  /** 只重渲染详情页里指定题号的题卡（统计到达等），不整块重建详情。 */
  function refreshPaperDetailCards(ids) {
    const detail = state.paperGallery.detail;
    if (!detail || state.space !== 'papers') return false;
    const set = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean));
    if (set.size === 0) return false;
    const ctx = paperDetailCtx();
    let changed = false;
    document.querySelectorAll('.pg-detail-list .q-card').forEach((card) => {
      const id = card.dataset.id;
      if (!set.has(id)) return;
      const item = (detail.items ?? []).find((entry) => entry.id === id);
      if (!item) return;
      try { if (replaceCardNode(card, renderQuestionCard(item, ctx))) changed = true; } catch (error) { console.error('render detail card failed', id, error); }
    });
    return changed;
  }

  /** 简化列表单行：拖拽手柄 + 题号 + 标题摘要 + 题型/难度/题号/来源 + ↑↓/移除。 */
  function pgSimpleItemHtml(item, label, opts = {}) {
    const id = escapeHtml(item.id);
    const typeLabel = String(item.type || '').trim() || '未标题型';
    const diff = item.difficulty ? `<span class="tag tag--diff">难度 ${escapeHtml(item.difficulty)}</span>` : '';
    const hasAnswer = questionHasAnswer(item, { texts: state.paperGallery.detail?.texts ?? {} });
    const answer = `<span class="pg-simple-answer ${hasAnswer ? 'is-yes' : 'is-no'}" title="${hasAnswer ? '题干原文含答案/解析内容' : '题干原文没有答案/解析内容'}">${hasAnswer ? '有答案' : '无答案'}</span>`;
    const source = item.source ? `<span class="pg-simple-source">${escapeHtml(item.source)}</span>` : '';
    const remove = opts.toolsScope === 'order' && opts.writable !== false
      ? `<button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="remove" data-pg-item-id="${id}" title="从试卷移除（不删题库）">移除</button>`
      : '';
    const full = String(item.excerpt || item.title || item.id || '').replace(/\s+/g, ' ').trim();
    const dragDisabled = opts.draggable === false;
    return `<div class="pg-simple-item"${dragDisabled ? '' : ' draggable="true"'} data-pg-simple-id="${id}"${opts.groupKey ? ` data-pg-group="${escapeHtml(opts.groupKey)}"` : ''}>
      ${dragDisabled ? '' : '<span class="pg-simple-handle" aria-hidden="true" title="拖动排序">⋮⋮</span>'}
      <span class="pg-simple-seq">${escapeHtml(String(label))}</span>
      <div class="pg-simple-main">
        <div class="pg-simple-title" title="${escapeHtml(full)}">${escapeHtml(shortOf(item))}</div>
        <div class="pg-simple-sub"><span class="tag tag--type">${escapeHtml(typeLabel)}</span>${diff}${answer}<span class="pg-simple-id">${id}</span>${source}</div>
      </div>
      <div class="pg-simple-ops">
        ${opts.writable === false ? '' : `<button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="up" data-pg-item-id="${id}"${opts.canUp ? '' : ' disabled'} title="上移">↑</button>
        <button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="down" data-pg-item-id="${id}"${opts.canDown ? '' : ' disabled'} title="下移">↓</button>
        ${remove}`}
      </div>
    </div>`;
  }

  /** 详情内容（头信息 + 操作条 + 题卡列表）与旧详情页完全同源，三列右栏与独立详情页共用。 */
  function pgDetailSectionsHtml(detail, node) {
    const idCount = (node.ids ?? []).length;
    const missingCount = detail.loading ? 0 : Math.max(0, idCount - detail.items.length);
    const view = detail.view === 'type' ? 'type' : 'order';
    const style = detail.style === 'simple' ? 'simple' : 'full';
    const simple = style === 'simple';
    const headHtml = `<h1>${escapeHtml(node.name)}</h1>
      <div class="pg-detail-chips">${pgMetaChips(node) || '<span class="pg-chip">未标注元数据</span>'}</div>
      <div class="pg-detail-meta"><span>题数 ${idCount}${detail.loading ? '' : `（缺失 ${missingCount}）`}</span><span>更新 ${escapeHtml(String(node.updatedAt ?? '').slice(0, 10) || '—')}</span><span>${node.origin === 'export' ? '导出工程' : '手工建卷'}</span></div>`;
    const actionsHtml = pgDetailActionsHtml(detail, node);
    const detailWritable = pb4NodeWritable(node);
    let listHtml = '';
    if (detail.loading) {
      listHtml = '<p class="pg-empty">正在读取整卷题目…</p>';
    } else if (detail.items.length === 0) {
      listHtml = `<div class="pg-empty"><strong>这张卷子还没有题目</strong><p>${detail.error ? escapeHtml(detail.error) : '点下方按钮从题库选题加入本卷；也可以从试题栏建卷后再加题。'}</p>${detailWritable ? `<button class="btn btn--primary btn--sm" type="button" data-pg-action="add-items" data-pg-id="${escapeHtml(node.id)}">＋ 从题库添加题目</button>` : ''}</div>`;
    } else {
      const ctx = paperDetailCtx();
      const allIds = Array.isArray(node.ids) ? node.ids : [];
      const renderItem = (item, label, opts = {}) => {
        try {
          if (simple) {
            return pgSimpleItemHtml(item, label, Object.assign({}, opts, { writable: detailWritable, draggable: detailWritable }));
          }
          const prefix = label === null ? '' : `<div class="pg-detail-seq">${escapeHtml(String(label))}</div>`;
          const toolsScope = opts.toolsScope === 'type' ? 'type' : 'order';
          const canUp = opts.canUp === true;
          const canDown = opts.canDown === true;
          const removeBtn = toolsScope === 'order' && detailWritable
            ? `<button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="remove" data-pg-item-id="${escapeHtml(item.id)}" title="从试卷移除（不删题库）">移除</button>`
            : '';
          const tools = detailWritable
            ? `<div class="pg-item-tools"><button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="up" data-pg-item-id="${escapeHtml(item.id)}"${canUp ? '' : ' disabled'} title="上移">↑</button><button type="button" class="btn btn--ghost btn--sm" data-pg-item-action="down" data-pg-item-id="${escapeHtml(item.id)}"${canDown ? '' : ' disabled'} title="下移">↓</button>${removeBtn}</div>`
            : '';
          const head = `<div class="pg-item-head">${prefix}${tools}</div>`;
          return `<div class="pg-detail-order-item" data-pg-item="${escapeHtml(item.id)}">${head}${renderQuestionCard(item, ctx)}</div>`;
        } catch (error) {
          console.error('paper detail card failed', item?.id, error);
          return `<article class="q-card" data-id="${escapeHtml(item?.id ?? '')}"><div class="q-card-main"><strong>题卡渲染失败</strong><p>${escapeHtml(String(error?.message ?? error))}</p></div></article>`;
        }
      };
      const html = [];
      if (detail.error) html.push(`<p class="pg-detail-note">${escapeHtml(detail.error)}</p>`);
      if (view === 'type') {
        html.push(simple
          ? '<p class="pg-detail-note">按题型分组：选择题 → 填空题（实验题）→ 计算题；组内拖动或 ↑↓ 仅调整该题型内的题目顺序，不改动试卷原顺序与导出顺序；悬停题目可预览完整题卡</p>'
          : '<p class="pg-detail-note">按题型分组：选择题 → 填空题（实验题）→ 计算题；组内 ↑↓ 仅调整该题型内的题目顺序，不改动试卷原顺序与导出顺序</p>');
        const roman = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
        pgDetailTypeGroups(detail).forEach((group, section) => {
          html.push(`<section class="pg-detail-group${simple ? ' pg-simple-group' : ''}" data-pg-type-group="${group.key}"><h2>${roman[section] ?? String(section + 1)}、${escapeHtml(group.label)}（${group.items.length}）</h2>`);
          group.items.forEach((item, index) => {
            html.push(renderItem(item, index + 1, {
              toolsScope: 'type',
              groupKey: group.key,
              canUp: index > 0,
              canDown: index < group.items.length - 1
            }));
          });
          html.push('</section>');
        });
      } else {
        if (simple) html.push('<p class="pg-detail-note">拖动题目可调整试卷原顺序；悬停题目可预览完整题卡</p>');
        detail.items.forEach((item, index) => {
          const position = allIds.indexOf(item.id);
          html.push(renderItem(item, index + 1, {
            toolsScope: 'order',
            canUp: position > 0,
            canDown: position >= 0 && position < allIds.length - 1
          }));
        });
      }
      listHtml = html.join('');
    }
    return { crumb: `精品卷 / ${node.name}`, headHtml, actionsHtml, listHtml };
  }

  document.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-pg-detail-view]');
    const styleToggle = event.target.closest('[data-pg-detail-style]');
    if (!toggle && !styleToggle) return;
    const detail = state.paperGallery.detail;
    if (!detail) return;
    if (toggle) {
      const next = toggle.dataset.pgDetailView === 'type' ? 'type' : 'order';
      if (detail.view === next) return;
      detail.view = next;
      hideTrayPreview();
      pgDetailSetScrollTop(0);
      // 仅改变查看分组：不 PATCH、不写 papers.json、不改变导出顺序
      renderPaperDetail();
      return;
    }
    const nextStyle = styleToggle.dataset.pgDetailStyle === 'simple' ? 'simple' : 'full';
    if ((detail.style === 'simple' ? 'simple' : 'full') === nextStyle) return;
    detail.style = nextStyle;
    pgSaveDetailStylePref(nextStyle);
    hideTrayPreview();
    pgDetailSetScrollTop(0);
    renderPaperDetail();
  });

  function renderPaperDetail() {
    if (state.space !== 'papers') return;
    const gallery = state.paperGallery;
    const detail = gallery.detail;
    const viewList = $('#pg-view-list');
    const pane = $('#pg-detail-pane');
    const paneBody = $('#pg-detail-inline');
    const inline = Boolean(detail && detail.inline);
    if (viewList) viewList.classList.toggle('has-inline-detail', inline);
    if (pane) {
      pane.classList.toggle('is-open', inline);
      pane.setAttribute('aria-hidden', String(!inline));
    }
    if (paneBody) paneBody.hidden = !inline;
    if (!detail) {
      document.querySelectorAll('#pg-list [data-pg-card].is-active').forEach((card) => card.classList.remove('is-active'));
      return;
    }
    const node = detail.node;
    const parts = pgDetailSectionsHtml(detail, node);
    const simple = detail.style === 'simple';
    const cartKey = [...state.cart].join('|');
    const inlineCrumb = $('#pg-detail-inline-crumb');
    const inlineCompact = $('#pg-detail-inline-compact');
    const inlineScroll = $('#pg-detail-inline-scroll');
    const inlineHead = $('#pg-detail-inline-head');
    const inlineActions = $('#pg-detail-inline-actions');
    const inlineList = $('#pg-detail-inline-list');
    if (inline) {
      if (inlineCrumb) inlineCrumb.textContent = parts.crumb;
      if (inlineCompact) inlineCompact.textContent = node.name;
      if (inlineHead) inlineHead.innerHTML = parts.headHtml;
      if (inlineActions) { inlineActions.innerHTML = parts.actionsHtml; inlineActions.dataset.cartKey = cartKey; }
      if (inlineList) { inlineList.innerHTML = parts.listHtml; inlineList.classList.toggle('pg-detail-list--simple', simple); }
      document.querySelectorAll('#pg-list [data-pg-card]').forEach((card) => card.classList.toggle('is-active', card.dataset.pgCard === detail.id));
      if (inlineScroll) {
        if (detail._scrollFor !== detail.id) { detail._scrollFor = detail.id; inlineScroll.scrollTop = 0; }
        syncDetailScrollState(inlineScroll);
      }
      return;
    }
    const crumb = $('#pg-detail-crumb'); if (crumb) crumb.textContent = parts.crumb;
    const compact = $('#pg-detail-compact'); if (compact) compact.textContent = node.name;
    const head = $('#pg-detail-head'); if (head) head.innerHTML = parts.headHtml;
    const actions = $('#pg-detail-actions');
    if (actions) { actions.innerHTML = parts.actionsHtml; actions.dataset.cartKey = cartKey; }
    const list = $('#pg-detail-list');
    if (list) { list.innerHTML = parts.listHtml; list.classList.toggle('pg-detail-list--simple', simple); }
    const scrollEl = $('#pg-detail-scroll');
    if (scrollEl) {
      if (detail._scrollFor !== detail.id) { detail._scrollFor = detail.id; scrollEl.scrollTop = 0; }
      syncDetailScrollState(scrollEl);
    }
  }

  function closePaperDetail() {
    if (pgPicker.open) pgPickerClose();
    clearDetailPreviewTimer();
    hideTrayPreview();
    closeDetailMenus();
    const closedId = state.paperGallery.detail?.id ?? '';
    state.paperGallery.detail = null;
    showPaperGalleryListView();
    syncManageHash('papers');
    renderPaperGallery();
    if (closedId) {
      const restoreFocus = () => {
        if (state.paperGallery.detail) return;
        const trigger = [...document.querySelectorAll('#pg-list [data-pg-card]')]
          .find((card) => card.dataset.pgCard === closedId)
          ?.querySelector('[data-pg-action="open"]');
        if (trigger) trigger.focus({ preventScroll: true });
      };
      restoreFocus();
      // hashchange 会触发一次列表重绘，下一帧再恢复焦点到触发卡片
      setTimeout(restoreFocus, 40);
    }
  }

  async function loadSourceTree() {
    try {
      const data = await apiJson(`${API_PREFIX}/items?pageSize=1`);
      const facets = data?.facets?.source ?? [];
      state.filterTrees.sources = facets.map((entry) => ({ name: String(entry.value ?? ''), count: Number(entry.count ?? 0) })).filter((entry) => entry.name !== '');
    } catch { state.filterTrees.sources = []; }
    renderFilterTree();
  }

  async function loadFilterTrees() {
    try {
      const [knowledge, catalog] = await Promise.all([
        apiJson(`${API_PREFIX}/knowledge-points`),
        apiJson(`${API_PREFIX}/catalog`)
      ]);
      if (knowledge.ok) state.filterTrees.knowledge = knowledge;
      if (catalog.ok) state.filterTrees.catalog = catalog;
      if (!state.filterTreeInitialized) {
        for (const group of knowledge.groups ?? []) if ((group.path ?? []).length <= 1) state.filterTreeExpanded.add(`knowledge:${group.id}`);
        state.filterTreeInitialized = true;
      }
    } catch { /* keep empty */ }
    await Promise.all([loadPapers(), loadSourceTree()]);
    renderFilterTree();
    const treeBody = $('#filter-tree-body'); if (treeBody) treeBody.scrollTop = 0;
  }

  function bankQuery() {
    const filters = state.filters;
    const params = new URLSearchParams();
    if (filters.search.trim() !== '') params.set('q', filters.search.trim());
    if (filters.type !== 'all') params.set('types', filters.type);
    if (filters.track.size > 0) params.set('tracks', [...filters.track].join(','));
    if (filters.stage.size > 0) params.set('stages', [...filters.stage].join(','));
    if (filters.kind.size > 0) params.set('kinds', [...filters.kind].join(','));
    if (filters.review.size > 0) params.set('reviews', [...filters.review].join(','));
    if (filters.knowledgeGroups.size > 0) params.set('knowledgeGroups', [...filters.knowledgeGroups].join(','));
    if (filters.catalog.size > 0) params.set('catalog', [...filters.catalog].join(','));
    if (filters.sources.size > 0) params.set('sources', [...filters.sources].join(','));
    if (filters.paperId) {
      const paper = (state.filterTrees.papers?.paperTree?.nodes ?? []).find((node) => node.id === filters.paperId && node.type === 'paper');
      if (paper?.ids?.length) {
        params.set('ids', paper.ids.join(','));
        state.bank.page = 1;
        state.bank.pageSize = Math.max(paper.ids.length, 50);
      }
    }
    params.set('page', String(state.bank.page));
    params.set('pageSize', String(state.bank.pageSize));
    return params.toString();
  }

  function renderPager() {
    const infos = [$('#bank-pager-info'), $('#bank-pager-info-top')].filter(Boolean);
    const holders = [$('#bank-pager-btns'), $('#bank-pager-btns-top')].filter(Boolean);
    if (infos.length === 0 || holders.length === 0) return;
    const bank = state.bank;
    for (const id of ['#bank-page-size', '#bank-page-size-top']) {
      const size = $(id);
      if (size && size.value !== String(bank.pageSize)) size.value = String(bank.pageSize);
    }
    const infoText = bank.loading
      ? '正在读取…'
      : (bank.error ? '读取失败' : `共 ${formatNumber(bank.total)} 题 · 第 ${bank.page}/${bank.pages} 页 · 每页 ${bank.pageSize} 题`);
    for (const info of infos) info.textContent = infoText;

    if (bank.loading) {
      // 翻页时保留上一页的分页按钮（置灰），避免请求稍慢就“快速导航消失”。
      for (const holder of holders) {
        if (holder.childElementCount > 0) {
          holder.classList.add('is-loading');
          holder.querySelectorAll('button').forEach((button) => { button.disabled = true; });
        } else {
          holder.innerHTML = '';
        }
      }
      return;
    }
    let buttons = '';
    if (!bank.error && bank.pages > 1) {
      const pages = new Set([1, bank.pages, bank.page, bank.page - 1, bank.page + 1, bank.page - 2, bank.page + 2]);
      const ordered = [...pages].filter((page) => page >= 1 && page <= bank.pages).sort((a, b) => a - b);
      const list = [`<button type="button" data-page="${bank.page - 1}"${bank.page <= 1 ? ' disabled' : ''}>‹</button>`];
      let previous = 0;
      for (const page of ordered) {
        if (previous !== 0 && page - previous > 1) list.push('<span>…</span>');
        list.push(`<button type="button" data-page="${page}" class="${page === bank.page ? 'is-active' : ''}">${page}</button>`);
        previous = page;
      }
      list.push(`<button type="button" data-page="${bank.page + 1}"${bank.page >= bank.pages ? ' disabled' : ''}>›</button>`);
      buttons = list.join('');
    }
    for (const holder of holders) {
      holder.classList.remove('is-loading');
      holder.innerHTML = buttons;
    }
  }

  function renderActiveFilters() {
    const holder = $('#bank-active-filters');
    if (!holder) return;
    const groups = [
      ['track', '轨道', state.filters.track],
      ['stage', '阶段', state.filters.stage],
      ['kind', '种类', state.filters.kind],
      ['review', '复核', state.filters.review]
    ];
    const chips = [];
    for (const [name, label, set] of groups) {
      for (const value of set) {
        chips.push(`<button class="bank-filter-chip" type="button" data-filter-remove="${name}" data-filter-value="${escapeHtml(value)}"><span>${escapeHtml(label)} · ${escapeHtml(value)}</span><b>×</b></button>`);
      }
    }
    if (state.filters.type !== 'all') {
      chips.push(`<button class="bank-filter-chip" type="button" data-filter-remove="type" data-filter-value="${escapeHtml(state.filters.type)}"><span>题型 · ${escapeHtml(state.filters.type)}</span><b>×</b></button>`);
    }
    if (chips.length === 0) { holder.hidden = true; holder.innerHTML = ''; return; }
    holder.hidden = false;
    holder.innerHTML = `<span class="bank-active-label">已选</span>${chips.join('')}<button class="bank-filter-clear" type="button" data-filter-clear>清除全部</button>`;
  }

  function renderBank() {
    const list = $('#bank-list');
    if (!list) return;
    const bank = state.bank;

    if (bank.loading && bank.items.length === 0) {
      list.innerHTML = '<div class="bank-loading"><span></span><span></span><span></span><strong>正在读取题库…</strong></div>';
    } else if (bank.error) {
      list.innerHTML = `<div class="bank-error">${ICON('database')}<strong>题库读取失败</strong><p>${escapeHtml(bank.error)}</p><button class="btn btn--ghost" type="button" data-bank-retry>重试</button></div>`;
    } else if (bank.items.length === 0) {
      list.innerHTML = `<div class="bank-empty">${ICON('search')}<strong>没有匹配的题目</strong><p>调整筛选条件，或清除筛选后再试。</p><button class="btn btn--ghost btn--sm" type="button" data-filter-clear>清除筛选</button></div>`;
    } else {
      // 单张题卡渲染失败（少见但真实存在）不能把整页分页状态一起带走：
      // 失败卡显示占位，其它卡和分页继续可用。
      list.innerHTML = bank.items.map((item) => {
        try { return renderQuestionCard(item); }
        catch (error) {
          console.error('render bank card failed', item?.id, error);
          return `<article class="q-card" data-id="${escapeHtml(item?.id ?? '')}"><div class="q-card-main"><div class="q-card-head"><span class="q-card-id">${escapeHtml(item?.id ?? '未知题目')}</span></div><div class="bank-error"><strong>这道题卡渲染失败</strong><p>${escapeHtml(String(error?.message ?? error))}</p></div></div></article>`;
        }
      }).join('');
    }
    list.classList.toggle('is-loading', bank.loading && bank.items.length > 0);

    const result = $('#bank-result');
    if (result) {
      result.textContent = bank.loading
        ? '正在读取…'
        : (bank.error ? '读取失败' : `第 ${bank.page} / ${bank.pages} 页 · 共 ${formatNumber(bank.total)} 题${bank.textsError ? ' · 题卡原文未取到' : ''}`);
    }

    const count = $('#bank-count');
    if (count) {
      count.textContent = bank.error
        ? '宿主未就绪'
        : (bank.loading && bank.total === 0 ? '读取中…' : `共 ${formatNumber(bank.total)} 题`);
    }

    const selectAll = $('#select-all');
    if (selectAll) {
      const selectedSet = metaBatch.active ? metaBatch.selected : state.cart;
      const selectedCount = bank.items.filter((item) => selectedSet.has(item.id)).length;
      selectAll.checked = bank.items.length > 0 && selectedCount === bank.items.length;
      selectAll.indeterminate = selectedCount > 0 && selectedCount < bank.items.length;
      selectAll.disabled = bank.items.length === 0;
    }

    if (!bank.loading && !bank.error) applyTotal(bank.total);
    renderActiveFilters();
    renderPager();
    updateMetaBatchBar();
  }

  function bankJsonWithTimeout(pathname, options = {}, timeoutMs = 20000) {
    let timer = 0;
    return Promise.race([
      apiJson(pathname, options),
      new Promise((_, reject) => {
        timer = window.setTimeout(() => reject(new Error(`读取超时（${timeoutMs / 1000}s）`)), timeoutMs);
      })
    ]).finally(() => window.clearTimeout(timer));
  }

  async function loadBank() {
    const bank = state.bank;
    const token = ++bank.requestId;
    bank.abort?.abort();
    bank.abort = new AbortController();
    bank.loading = true;
    bank.error = null;
    bank.textsError = null;
    renderBank();

    try {
      const result = await bankJsonWithTimeout(`${API_V2}/items?${bankQuery()}&include=texts`, { signal: bank.abort.signal });
      if (token !== bank.requestId) return;

      bank.loading = false;
      if (result.ok !== true) {
        bank.items = [];
        bank.total = 0;
        bank.pages = 1;
        bank.error = result.message || '题库读取失败';
        renderBank();
        return;
      }

      bank.items = Array.isArray(result.items) ? result.items : [];
      // 试卷模式：后端 ids 是集合过滤（索引序），这里按试卷保存的 ID 顺序重排，保留原卷题序。
      if (state.filters.paperId) {
        const paper = (state.filterTrees.papers?.paperTree?.nodes ?? []).find((node) => node.id === state.filters.paperId && node.type === 'paper');
        if (paper?.ids?.length) {
          const order = new Map(paper.ids.map((id, index) => [id, index]));
          bank.items.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
        }
      }
      bank.total = Number(result.total) || 0;
      bank.page = Number(result.page) || 1;
      bank.pages = Number(result.pages) || 1;
      rememberPage('bank', bank.page);
      if (result.facets && typeof result.facets === 'object') bank.facets = result.facets;
      if (bank.facets) renderFilterFacets(bank.facets);
      bank.texts = result.texts && typeof result.texts === 'object' ? result.texts : {};
      const renderAssetsReady = Boolean(window.GuaMarkdown && window.katex);
      if (!renderAssetsReady) bank.textsError = '题卡渲染资源未加载，重启 DSH 后生效';
      renderBank();

      const statsIds = bank.items.map((item) => item.id).filter((id) => !questionStats.has(id));
      void ensureQuestionStats(statsIds).then((changed) => {
        if (!changed) return;
        const readyIds = statsIds.filter((id) => questionStats.has(id));
        if (readyIds.length > 0) renderBankCards(readyIds);
      });
      const ids = bank.items.map((item) => item.id).filter((id) => bank.texts[id] === undefined);
      if (ids.length === 0) return;
      const texts = await fetchItemTexts(ids);
      if (token !== bank.requestId) return;
      bank.texts = texts.texts && typeof texts.texts === 'object' ? texts.texts : {};
      if (texts.ok === true) {
        if (renderAssetsReady) bank.textsError = null;
      } else {
        bank.textsError = texts.message || '题卡原文取不到';
      }
      renderBank();
    } catch (error) {
      if (token !== bank.requestId || error?.name === 'AbortError') return;
      bank.loading = false;
      bank.items = [];
      bank.total = 0;
      bank.pages = 1;
      bank.error = `题库读取失败：${error?.message ?? error}`;
      console.error('load bank failed', error);
      renderBank();
    } finally {
      if (token === bank.requestId) { bank.loading = false; scheduleFilterCount(); }
    }
  }

  function syncTrashUI() {
    const ids = trashState.items.map((item) => item.trashId);
    const selected = ids.filter((id) => trashState.selected.has(id)).length;
    const all = ids.length > 0 && selected === ids.length;
    const selectAll = $('#trash-select-all');
    if (selectAll) { selectAll.checked = all; selectAll.indeterminate = selected > 0 && !all; selectAll.disabled = ids.length === 0; }
    const restore = $('#trash-restore'); if (restore) { restore.disabled = trashState.selected.size === 0; restore.textContent = trashState.selected.size > 0 ? `恢复选中（${trashState.selected.size}）` : '恢复选中'; }
    const purge = $('#trash-purge'); if (purge) { purge.disabled = trashState.selected.size === 0; purge.textContent = trashState.selected.size > 0 ? `彻底删除（${trashState.selected.size}）` : '彻底删除'; }
    const count = $('#trash-count'); if (count) count.textContent = trashState.loading ? '正在读取…' : (trashState.error ? '读取失败' : `共 ${formatNumber(trashState.items.length)} 道`);
    setText('nav-trash-count', trashState.loading ? '…' : (trashState.error ? '—' : String(trashState.items.length)));
  }

  function renderTrash() {
    const list = $('#trash-list');
    if (!list) return;
    if (trashState.loading) { list.innerHTML = '<div class="bank-loading"><span></span><span></span><span></span><strong>正在读取回收站…</strong></div>'; syncTrashUI(); return; }
    if (trashState.error) { list.innerHTML = `<div class="bank-error">${ICON('trash')}<strong>回收站读取失败</strong><p>${escapeHtml(trashState.error)}</p><button class="btn btn--ghost btn--sm" type="button" data-trash-retry>重试</button></div>`; syncTrashUI(); return; }
    if (trashState.items.length === 0) { list.innerHTML = `<div class="bank-empty">${ICON('trash')}<strong>回收站是空的</strong><p>从题目精修删除的题目会出现在这里，可恢复或彻底删除。</p></div>`; syncTrashUI(); return; }
    list.innerHTML = trashState.items.map((item) => {
      const selected = trashState.selected.has(item.trashId);
      const when = item.deletedAt ? relativeTime(item.deletedAt) : '';
      return `<article class="trash-item${selected ? ' is-selected' : ''}" data-trash-id="${escapeHtml(item.trashId)}">
        <label class="trash-item-check" title="选择题目"><input type="checkbox" data-trash-select="${escapeHtml(item.trashId)}"${selected ? ' checked' : ''}></label>
        <span class="trash-item-id">${escapeHtml(item.id || '')}</span>
        <div class="trash-item-main"><div class="trash-item-title" title="${escapeHtml(item.title || '')}">${escapeHtml(item.title || '（无标题）')}</div><div class="trash-item-meta">${escapeHtml(when)}${item.source ? ` · ${escapeHtml(item.source)}` : ''}${item.type ? ` · ${escapeHtml(item.type)}` : ''}${item.hasFigures ? ' · 含题图' : ''}</div></div>
        <div class="trash-item-actions"><button class="btn btn--ghost btn--sm" type="button" data-trash-restore="${escapeHtml(item.trashId)}">恢复</button><button class="btn btn--ghost btn--sm" type="button" data-trash-purge="${escapeHtml(item.trashId)}">彻底删除</button></div>
      </article>`;
    }).join('');
    syncTrashUI();
  }

  async function loadTrash() {
    const token = ++trashState.requestId;
    trashState.loading = true;
    trashState.error = null;
    renderTrash();
    try {
      const result = await bankJsonWithTimeout(`${API_PREFIX}/trash`);
      if (token !== trashState.requestId) return;
      if (result.ok !== true) throw new Error(result.message || '回收站读取失败');
      trashState.items = Array.isArray(result.items) ? result.items : [];
    } catch (error) {
      if (token !== trashState.requestId) return;
      trashState.items = [];
      trashState.error = String(error?.message ?? error);
    } finally {
      if (token === trashState.requestId) { trashState.loading = false; renderTrash(); }
    }
  }

  async function restoreTrashItems(trashIds) {
    const ids = [...new Set((Array.isArray(trashIds) ? trashIds : [trashIds]).filter(Boolean))];
    if (ids.length === 0) return;
    if (!window.confirm(`恢复 ${ids.length} 道题到题库？`)) return;
    try {
      const result = await apiJson(`${API_PREFIX}/trash/restore`, { method: 'POST', body: { trashIds: ids } });
      if (result.ok !== true) throw new Error(result.message || '恢复失败');
      for (const id of ids) trashState.selected.delete(id);
      showToast(`已恢复 ${Array.isArray(result.restored) ? result.restored.length : 0} 道题`);
      await loadTrash();
      void loadBank();
    } catch (error) { showToast(`恢复失败：${error?.message ?? error}`); }
  }

  async function purgeTrashItems(trashIds) {
    const ids = [...new Set((Array.isArray(trashIds) ? trashIds : [trashIds]).filter(Boolean))];
    if (ids.length === 0) return;
    if (!window.confirm(`彻底删除 ${ids.length} 道题？此操作不可恢复。`)) return;
    try {
      const result = await apiJson(`${API_PREFIX}/trash/purge`, { method: 'POST', body: { trashIds: ids } });
      if (result.ok !== true) throw new Error(result.message || '彻底删除失败');
      for (const id of ids) trashState.selected.delete(id);
      showToast(`已彻底删除 ${Array.isArray(result.purged) ? result.purged.length : 0} 道题`);
      await loadTrash();
    } catch (error) { showToast(`彻底删除失败：${error?.message ?? error}`); }
  }

  /** 试题栏顺序表：id → 在试题栏里的第几位（从 1 开始）。 */
  function cartOrderMap() {
    const map = new Map();
    let index = 0;
    for (const id of state.cart) { index += 1; map.set(id, index); }
    return map;
  }

  /** 只改「加入/移出试题栏」按钮的文案与 aria，不重建卡片；状态未变时零 DOM 写入。 */
  function syncCartToggleButton(card, cartSelected) {
    const button = card?.querySelector('[data-cart-toggle]');
    if (!button) return;
    if ((button.getAttribute('aria-pressed') === 'true') === cartSelected) return;
    button.setAttribute('aria-pressed', String(cartSelected));
    button.title = cartSelected ? '从试题栏移除' : '加入试题栏';
    button.innerHTML = `${ICON('layers')}${cartSelected ? '移出试题栏' : '加入试题栏'}`;
  }

  /** 序号徽标：固定槽位，只改 class/文本，内容未变时不写 DOM。 */
  function syncQuestionCardOrderBadge(badge, order) {
    if (!badge) return;
    const show = order > 0;
    const nextText = show ? String(order) : '';
    const sameSlot = badge.classList.contains('is-empty') === !show;
    if (sameSlot && badge.textContent === nextText) return;
    badge.classList.toggle('is-empty', !show);
    badge.textContent = nextText;
    if (show) { badge.title = `在试题栏里排第 ${order} 位`; badge.removeAttribute('aria-hidden'); }
    else { badge.removeAttribute('title'); badge.setAttribute('aria-hidden', 'true'); }
  }

  /** 局部同步单张题卡的试题栏选中态 / 勾选 / 序号徽标（不替换任何节点）。 */
  function syncQuestionCardCartState(card, cartSelected, order = 0) {
    if (!card) return;
    card.classList.toggle('is-selected', cartSelected);
    card.classList.toggle('is-in-cart', order > 0);
    const input = card.querySelector('.q-check input[data-select]');
    if (input && input.checked !== cartSelected) input.checked = cartSelected;
    const check = card.querySelector('.q-check');
    if (check) {
      const id = card.dataset.id ?? '';
      check.setAttribute('aria-label', `${cartSelected ? '从试题栏移出' : '加入试题栏'} ${id}`.trim());
      check.title = cartSelected ? '已在试题栏，点击移出' : '加入试题栏';
    }
    syncCartToggleButton(card, cartSelected);
    syncQuestionCardOrderBadge(card.querySelector('.q-card-order'), order);
  }

  function syncBankCardCartState(id, orderMap) {
    const card = [...document.querySelectorAll('#bank-list .q-card')].find((node) => node.dataset.id === id);
    if (!card) return;
    const selected = state.cart.has(id);
    if (metaBatch.active) {
      // 批量编辑模式下勾选/选中态属于批量选择，这里只同步「加入试题栏」按钮
      syncCartToggleButton(card, selected);
      return;
    }
    syncQuestionCardCartState(card, selected, orderMap.get(id) ?? 0);
  }

  /** 对全部已渲染题卡（题库列表 + 精品卷详情）做局部试题栏状态同步。 */
  function syncAllCartCardStates() {
    const orderMap = cartOrderMap();
    document.querySelectorAll('#bank-list .q-card').forEach((card) => {
      syncBankCardCartState(card.dataset.id, orderMap);
    });
    if (!state.paperGallery?.detail) return;
    document.querySelectorAll('.pg-detail-list .q-card').forEach((card) => {
      const id = card.dataset.id;
      syncQuestionCardCartState(card, state.cart.has(id), orderMap.get(id) ?? 0);
    });
    syncPaperDetailActions();
  }

  /** 只重渲染指定的题库题卡（统计信息到达 / 单卡补渲染用），不整列重建。 */
  function renderBankCards(ids) {
    const set = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean));
    if (set.size === 0) return;
    const byId = new Map(state.bank.items.map((entry) => [entry.id, entry]));
    document.querySelectorAll('#bank-list .q-card').forEach((card) => {
      const id = card.dataset.id;
      if (!set.has(id)) return;
      const item = byId.get(id);
      if (!item) return;
      try { replaceCardNode(card, renderQuestionCard(item)); } catch (error) { console.error('render bank card failed', id, error); }
    });
  }

  function toggleCart(id, force) {
    const exists = state.cart.has(id);
    const add = typeof force === 'boolean' ? force : !exists;
    const before = state.cart.size;
    const item = state.bank.items.find((entry) => entry.id === id)
      ?? state.paperGallery.detail?.items?.find((entry) => entry.id === id)
      ?? state.cartData.get(id) ?? null;

    if (add && !exists) {
      state.cart.add(id);
      if (item) state.cartData.set(id, item);
    } else if (!add && exists) {
      state.cart.delete(id);
      state.cartData.delete(id);
    }

    writeCart();
    const after = state.cart.size;
    if (after === 0 && before > 0) {
      if (state.drawerOpen) window.setTimeout(() => closeDrawer(), 220);
      showToast('试题栏已收起');
    }

    // 局部同步题卡选中态/序号/按钮 + 详情页操作条，不再整列重建题库列表
    syncAllCartCardStates();
    syncCartUI();
  }

  function writeCart() {
    try {
      const items = [...state.cart].map((id) => state.cartData.get(id) ?? { id });
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // 隐私模式/配额满：不持久化，但当前会话仍可用
    }
  }

  function restoreCart() {
    try {
      const raw = window.localStorage.getItem(CART_STORAGE_KEY);
      if (!raw) return;
      const items = JSON.parse(raw);
      if (!Array.isArray(items)) return;
      state.cart = new Set();
      state.cartData = new Map();
      for (const item of items) {
        const id = typeof item?.id === 'string' ? item.id : '';
        if (id === '' || state.cart.has(id)) continue;
        state.cart.add(id);
        state.cartData.set(id, { ...item, id });
      }
    } catch {
      // 坏数据直接忽略；下一次选择会覆盖
    }
  }

  function setCartOrder(ids) {
    const next = ids.filter((id) => state.cart.has(id));
    state.cart = new Set(next);
    writeCart();
    // 只更新序号徽标/按钮，不重建题卡（顺序变化不影响题库列表 DOM）
    syncAllCartCardStates();
    syncCartUI();
  }

  function moveCartItem(id, delta) {
    const current = [...state.cart];
    const at = current.indexOf(id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= current.length) return;
    current.splice(at, 1);
    current.splice(to, 0, id);
    setCartOrder(current);
  }

  function reorderCart(mode) {
    const current = [...state.cart];
    const next = mode === 'id'
      ? current.slice().sort((left, right) => left.localeCompare(right, 'zh-Hans-CN', { numeric: true }))
      : current.slice().reverse();
    setCartOrder(next);
  }

  function dropCartItem(fromId, toId) {
    if (typeof fromId !== 'string' || typeof toId !== 'string' || fromId === toId) return;
    const current = [...state.cart];
    const from = current.indexOf(fromId);
    const to = current.indexOf(toId);
    if (from < 0 || to < 0) return;
    current.splice(from, 1);
    current.splice(to, 0, fromId);
    setCartOrder(current);
  }

  function clearCart() {
    hideTrayPreview();
    const before = state.cart.size;
    state.cart.clear();
    state.cartData.clear();
    writeCart();
    if (before > 0 && state.drawerOpen) window.setTimeout(() => closeDrawer(), 220);
    syncAllCartCardStates();
    syncCartUI();
    showToast('试题栏已清空');
  }

  function cartItemMarkup(item, index, total) {
    return `
      <article class="cart-item" draggable="true" data-cart-id="${escapeHtml(item.id)}" title="拖动可排序；顺序就是导出顺序">
        <span class="cart-index">${String(index + 1).padStart(2, '0')}</span>
        <div class="cart-main">
          <strong>${escapeHtml(shortOf(item))}</strong>
          <div class="cart-sub"><span class="tag tag--type">${escapeHtml(item.type || '题目')}</span>${item.difficulty ? `<span class="tag tag--diff">难度 ${escapeHtml(item.difficulty)}</span>` : ''}<span>${escapeHtml(item.source || item.id)}</span></div>
        </div>
        <div class="cart-ops">
          <button type="button" data-move="-1" data-cart-move="${escapeHtml(item.id)}" aria-label="上移" title="上移一位"${index === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" data-move="1" data-cart-move="${escapeHtml(item.id)}" aria-label="下移" title="下移一位"${index === total - 1 ? ' disabled' : ''}>↓</button>
          <button class="cart-remove" type="button" data-remove="${escapeHtml(item.id)}" aria-label="移出 ${escapeHtml(item.id)}" title="移出试题栏">${ICON('x')}</button>
        </div>
      </article>`;
  }

  /**
   * 右侧试题栏列表：按 data-cart-id 复用已有节点，仅更新序号与上下按钮禁用态并调整节点顺序；
   * 新题建节点、已移除的删节点，不再每次 innerHTML 整表重建。
   */
  function renderCart() {
    hideTrayPreview();
    const list = $('#cart-list');
    const empty = $('#cart-empty');
    const summary = $('#cart-summary');
    if (!list) return;

    const items = [...state.cart].map((id) => state.cartData.get(id) ?? { id }).filter(Boolean);

    if (empty) empty.hidden = items.length > 0;
    if (summary) summary.hidden = items.length === 0;
    list.hidden = items.length === 0;

    const existing = new Map();
    [...list.children].forEach((node) => {
      const id = node.dataset?.cartId;
      if (id) existing.set(id, node);
      else node.remove();
    });
    const sigOf = (item) => `${item.id}|${item.type ?? ''}|${item.difficulty ?? ''}|${item.source ?? ''}|${shortOf(item)}`;

    const nextNodes = items.map((item, index) => {
      const sig = sigOf(item);
      const current = existing.get(item.id);
      existing.delete(item.id);
      if (current && current.__cartSig === sig) {
        const idx = current.querySelector('.cart-index');
        if (idx) idx.textContent = String(index + 1).padStart(2, '0');
        const up = current.querySelector('[data-move="-1"]');
        if (up) up.disabled = index === 0;
        const down = current.querySelector('[data-move="1"]');
        if (down) down.disabled = index === items.length - 1;
        return current;
      }
      const holder = document.createElement('div');
      holder.innerHTML = cartItemMarkup(item, index, items.length).trim();
      const node = holder.firstElementChild;
      node.__cartSig = sig;
      if (current) current.replaceWith(node);
      return node;
    });
    existing.forEach((node) => node.remove());

    nextNodes.forEach((node, index) => {
      if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null);
    });
  }

  function syncCartUI() {
    const count = state.cart.size;

    ['cart-count', 'drawer-cart-count', 'cart-launcher-count'].forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.textContent = String(count);
    });

    const total = $('#cart-total-count');
    if (total) total.textContent = String(count);

    syncExportRun();
    const sortId = $('#tray-sort-id');
    if (sortId) sortId.disabled = count < 2;
    const reverse = $('#tray-reverse');
    if (reverse) reverse.disabled = count < 2;

    renderCart();
    pgSyncCartButtons();

    const launcher = $('#cart-launcher');
    if (launcher) launcher.classList.toggle('is-hidden', state.space !== 'bank' || state.drawerOpen || count === 0);
    const selectedActions = $('#bank-selected-actions');
    if (selectedActions) selectedActions.hidden = count === 0;
    const batchEdit = $('#bank-batch-edit');
    if (batchEdit) batchEdit.textContent = count > 0 ? `批量编辑（${count}）` : '批量编辑';
    const solveBatchBtn = $('#bank-solve-batch');
    if (solveBatchBtn) solveBatchBtn.textContent = count > 0 ? `AI批量求解（${count}）` : 'AI批量求解';
  }

  const ITEM_TEXTS_CHUNK = 60;

  /** 分批读取题面原文：后端单次上限 60 篇，超过时逐批拼接，避免大题量卷后半只剩摘要（评审 P2-07）。 */
  async function fetchItemTexts(ids) {
    const unique = [...new Set((Array.isArray(ids) ? ids : []).map((value) => String(value)).filter(Boolean))];
    if (unique.length === 0) return { ok: true, texts: {} };
    const texts = {};
    let failure = null;
    for (let index = 0; index < unique.length; index += ITEM_TEXTS_CHUNK) {
      const chunk = unique.slice(index, index + ITEM_TEXTS_CHUNK);
      const result = await bankJsonWithTimeout(`${API_PREFIX}/item-texts`, { method: 'POST', body: { ids: chunk } });
      if (result.ok === true) {
        if (result.texts && typeof result.texts === 'object') Object.assign(texts, result.texts);
      } else {
        failure = result;
        break;
      }
    }
    if (failure) return { ok: false, message: failure.message || '题卡原文取不到', texts };
    return { ok: true, texts };
  }

  /** 通过已有文件下载接口把题库根下的相对路径交给浏览器下载（PDF / 工程 ZIP）。 */
  function downloadBankRel(rel, filename = '') {
    if (!rel) return;
    const url = `${API_V2}/storage/files/download?path=${encodeURIComponent(rel)}`;
    const anchor = document.createElement('a');
    anchor.href = url;
    if (filename) anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  /** 依次触发多个下载（如 PDF + 工程 ZIP）：间隔 350ms，避免浏览器吞掉连续下载。 */
  async function downloadBankRelSeq(rels) {
    const list = (Array.isArray(rels) ? rels : [rels]).filter(Boolean);
    for (let i = 0; i < list.length; i += 1) {
      downloadBankRel(list[i]);
      if (i < list.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 350));
    }
  }

  /** 编辑框内悬停预览取原文：暂存题直接读已取回的 _tex（必要时拉取暂存接口），已入库题沿用 item-texts。 */
  async function ensureWorkbenchItemText(id) {
    const workbenchItem = (workbenchState.items ?? []).find((entry) => entry.id === id);
    if (workbenchItem && typeof workbenchItem._tex === 'string') return workbenchItem._tex;
    if (workbenchState.adapter === 'staging' || /^TMP-/.test(String(id))) {
      const result = await apiJson(`${API_PREFIX}/staging/item?id=${encodeURIComponent(id)}`).catch(() => ({}));
      if (result.ok === true && result.item) {
        const tex = String(result.item.tex ?? '');
        if (workbenchItem) workbenchItem._tex = tex;
        if (workbenchState.item?.id === id) workbenchState.source.tex = workbenchState.source.tex || tex;
        return tex;
      }
      return undefined;
    }
    return ensureItemText(id);
  }

  function ensureItemText(id) {
    if (typeof state.bank.texts[id] === 'string') return Promise.resolve(state.bank.texts[id]);
    if (textRequests.has(id)) return textRequests.get(id);
    const promise = apiJson(`${API_PREFIX}/item-texts`, { method: 'POST', body: { ids: [id] } })
      .then((result) => {
        if (result.ok === true && typeof result.texts?.[id] === 'string') {
          state.bank.texts[id] = result.texts[id];
          return result.texts[id];
        }
        return undefined;
      })
      .catch(() => undefined)
      .finally(() => textRequests.delete(id));
    textRequests.set(id, promise);
    return promise;
  }

  function rememberSimilarItems(result) {
    for (const [id, item] of Object.entries(result?.items ?? {})) {
      if (id && item && typeof item === 'object') similarPreviewItems.set(id, item);
    }
  }

  function trayPreviewItem(id) {
    const detail = state.paperGallery.detail;
    return similarPreviewItems.get(id)
      ?? state.cartData.get(id)
      ?? state.bank.items.find((entry) => entry.id === id)
      ?? detail?.items?.find((entry) => entry.id === id)
      ?? workbenchState.items.find((entry) => entry.id === id)
      ?? { id };
  }

  function trayPreviewText(id) {
    const workbenchItem = (workbenchState.items ?? []).find((entry) => entry.id === id);
    if (workbenchItem && typeof workbenchItem._tex === 'string') return workbenchItem._tex;
    if (workbenchState.item?.id === id && typeof workbenchState.source?.tex === 'string' && workbenchState.source.tex !== '') return workbenchState.source.tex;
    const detail = state.paperGallery.detail;
    if (detail?.texts && typeof detail.texts[id] === 'string') return detail.texts[id];
    return state.bank.texts[id];
  }

  function trayPreviewHtml(id) {
    const item = trayPreviewItem(id);
    const text = trayPreviewText(id);
    const head = `<div class="tray-preview-head"><span class="q-card-id">${escapeHtml(id)}</span><span>题卡预览 · 悬停显示，移开即收</span></div>`;
    if (typeof text !== 'string') {
      return `${head}<div class="tray-preview-body"><p class="tray-preview-empty">正在取这题的原文…${item.excerpt ? `<br>${escapeHtml(String(item.excerpt).slice(0, 120))}…` : ''}</p></div>`;
    }
    const isWorkbenchItem = (workbenchState.items ?? []).some((entry) => entry.id === id);
    const baseCtx = trayPreviewCtx
      ? {
          ...trayPreviewCtx,
          texts: {
            ...(trayPreviewCtx.texts ?? {}),
            ...(typeof state.bank.texts[id] === 'string' ? { [id]: state.bank.texts[id] } : {})
          }
        }
      : (isWorkbenchItem
          ? { texts: { [id]: text }, cart: new Set(), answerOverrides: new Map(), showAnswers: state.showAnswers }
          : null);
    const bodyCtx = baseCtx
      ? { ...baseCtx, texts: { ...(baseCtx.texts ?? {}), [id]: text } }
      : null;
    const meta = `<div class="q-card-head"><span class="q-card-id">${escapeHtml(item.id ?? id)}</span>${renderQuestionTypeChip(item)}</div>${renderQuestionMeta(item, bodyCtx)}`;
    const source = item.source ? `<div class="q-card-source">来源：${escapeHtml(item.source)}</div>` : '';
    return `${head}<div class="tray-preview-body"><div class="tray-preview-card">${meta}${renderQuestionBody(item, null, false, bodyCtx)}${source}</div></div>`;
  }

  function placeTrayPreview(event) {
    const node = $('#tray-preview');
    if (!node || node.hidden) return;
    trayPreviewPoint = { x: event.clientX, y: event.clientY };
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    // 编辑框属于 top layer：预览框挂到 dialog 内，并按弹窗可见范围定位，避免被遮挡或裁切。
    const dialog = $('#edit-modal');
    if (dialog && node.parentElement === dialog) {
      const box = (dialog.querySelector('.edit-modal') ?? dialog).getBoundingClientRect();
      const minLeft = Math.max(12, box.left + 12);
      const maxLeft = Math.max(minLeft, Math.min(window.innerWidth - width - 12, box.right - width - 16));
      const top = Math.max(12, box.top + 64);
      const clampedTop = Math.min(top, Math.max(12, window.innerHeight - Math.min(height, window.innerHeight - 24) - 12));
      node.style.left = `${Math.round(Math.min(Math.max(minLeft, maxLeft), maxLeft))}px`;
      node.style.top = `${Math.round(clampedTop)}px`;
      return;
    }
    if (trayPreviewCorner === 'top-right' || trayPreviewCorner === 'bottom-right') {
      const topbar = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar')) || 0;
      const left = Math.max(12, window.innerWidth - width - 16);
      const top = trayPreviewCorner === 'top-right'
        ? Math.max(topbar + 10, 12)
        : Math.max(12, window.innerHeight - height - 16);
      node.style.left = `${Math.round(left)}px`;
      node.style.top = `${Math.round(top)}px`;
      return;
    }
    let left = event.clientX - width - 18;
    if (left < 12) left = event.clientX + 18;
    left = Math.min(Math.max(12, left), Math.max(12, window.innerWidth - width - 12));
    let top = event.clientY - 70;
    top = Math.min(Math.max(12, top), Math.max(12, window.innerHeight - Math.min(height, window.innerHeight - 24) - 12));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
  }

  function showTrayPreview(id, event, corner = '', ctx = null) {
    const node = $('#tray-preview');
    if (!node || dragCartId !== null || dragDetailItemId !== null) return;
    // 编辑框内的列表悬停：把预览挂进 dialog（top layer），否则会被模态框遮挡。
    const dialog = $('#edit-modal');
    const insideModal = Boolean(dialog && !dialog.hidden && (dialog.open || dialog.hasAttribute('open')) && event?.target?.closest?.('#edit-modal'));
    const host = insideModal ? dialog : document.body;
    if (node.parentElement !== host) host.appendChild(node);
    node.classList.toggle('tray-preview--in-modal', insideModal);
    trayPreviewId = id;
    trayPreviewCorner = corner === 'top-right' || corner === 'bottom-right' ? corner : '';
    trayPreviewCtx = ctx && typeof ctx === 'object' ? ctx : null;
    node.innerHTML = trayPreviewHtml(id);
    node.hidden = false;
    placeTrayPreview(event);
    const hasText = typeof trayPreviewText(id) === 'string';
    if (!hasText) {
      ensureWorkbenchItemText(id).then((text) => {
        if (text === undefined || trayPreviewId !== id) return;
        const detail = state.paperGallery.detail;
        if (detail && trayPreviewCtx) detail.texts[id] = text;
        node.innerHTML = trayPreviewHtml(id);
        placeTrayPreview({ clientX: trayPreviewPoint.x, clientY: trayPreviewPoint.y });
      });
    }
  }

  function hideTrayPreview() {
    trayPreviewId = '';
    trayPreviewCorner = '';
    trayPreviewCtx = null;
    const node = $('#tray-preview');
    if (node) node.hidden = true;
  }

  function showExportResult(result) {
    const node = $('#export-result');
    if (!node) return;
    node.hidden = false;
    if (result?.ok !== true) {
      node.className = 'export-result is-error';
      node.innerHTML = `<strong>导出失败</strong><div>${escapeHtml(result?.message || '宿主没有返回可用的导出结果')}</div>`;
      try { node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
      return;
    }

    const compile = result.compile ?? null;
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];
    const files = Array.isArray(result.files) ? result.files : [];
    const parts = [`<strong>已导出 ${escapeHtml(result.count ?? 0)} 题</strong>`];
    if (result.outDir) parts.push(`<div>目录：<code>${escapeHtml(result.outDir)}</code></div>`);
    if (files.length > 0) parts.push(`<div>文件：${files.map((file) => escapeHtml(file)).join('、')}</div>`);
    if (warnings.length > 0) parts.push(`<div>警告：${warnings.map((warning) => escapeHtml(warning)).join('；')}</div>`);
    if (compile !== null) {
      if (compile.ok === true) {
        parts.push(`<div>PDF 已生成（${escapeHtml(compile.passes)} 遍，清理 ${escapeHtml(compile.cleaned)} 个中间文件）</div>`);
      } else {
        parts.push(`<div class="export-log">编译失败：${escapeHtml(compile.error || '未知错误')}</div>`);
        if (compile.logTail) parts.push(`<div class="export-log">${escapeHtml(compile.logTail)}</div>`);
      }
    }
    const downloads = [];
    if (result.pdfRel) downloads.push(`<a class="btn btn--primary btn--sm" href="${API_V2}/storage/files/download?path=${encodeURIComponent(result.pdfRel)}" download>下载 PDF</a>`);
    if (result.outRel) downloads.push(`<a class="btn btn--ghost btn--sm" href="${API_V2}/storage/files/download?path=${encodeURIComponent(result.outRel)}" download>下载工程 ZIP</a>`);
    if (downloads.length > 0) parts.push(`<div class="export-downloads">${downloads.join('')}</div>`);
    node.className = `export-result${compile !== null && compile.ok !== true ? ' is-error' : ''}`;
    node.innerHTML = parts.join('');
    try { node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
  }

  /** 导出类型：project | cards；答题卡选题来源固定为试题栏（按条件选题为测试用，入口已隐去）。 */
  function exportMode() {
    return document.querySelector('[data-export-mode].is-active')?.dataset.exportMode === 'cards' ? 'cards' : 'project';
  }
  function cardSource() {
    return 'cart';
  }

  /* ----------------- 导出偏好持久化（评审 P2-10） ----------------- */
  const EXPORT_PREFS_KEY = 'physics-bank-v2.export-prefs.v1';
  function readExportPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(EXPORT_PREFS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return null;
      return raw;
    } catch { return null; }
  }
  function collectExportPrefs() {
    const val = (id) => $(id)?.value ?? '';
    const checked = (id) => $(id)?.checked === true;
    return {
      v: 1,
      mode: exportMode(),
      template: val('#paper-template'),
      title: val('#paper-title'),
      paperInfo: val('#paper-info'),
      groupBy: val('#paper-group'),
      printAnswer: checked('#paper-answer'),
      compile: checked('#paper-compile'),
      clean: checked('#paper-clean'),
      card: {
        title: val('#card-title'),
        start: val('#card-start'),
        points: val('#card-points'),
        minutes: val('#card-minutes'),
        minAnswer: val('#card-min-answer'),
        answerPages: val('#card-answer-pages'),
        forceNext: checked('#card-force-next'),
        idGrid: val('#card-id-grid'),
        answer: checked('#card-answer')
      }
    };
  }
  function saveExportPrefs() {
    try { localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(collectExportPrefs())); } catch { /* 隐私模式忽略 */ }
  }
  function applyExportPrefs() {
    const prefs = readExportPrefs();
    if (!prefs) return false;
    setExportMode(prefs.mode === 'cards' ? 'cards' : 'project');
    const setValue = (id, value, whitelist) => {
      const node = $(id);
      if (!node || typeof value !== 'string') return;
      if (Array.isArray(whitelist) && !whitelist.includes(value)) return;
      node.value = value;
    };
    const setCheck = (id, value) => {
      const node = $(id);
      if (node && typeof value === 'boolean') node.checked = value;
    };
    setValue('#paper-template', prefs.template, ['guaLearningPlan', 'guaExam']);
    setValue('#paper-title', prefs.title);
    setValue('#paper-info', prefs.paperInfo);
    setValue('#paper-group', prefs.groupBy, ['none', 'track', 'type', 'board', 'difficulty', 'kind', 'source']);
    setCheck('#paper-answer', prefs.printAnswer);
    setCheck('#paper-compile', prefs.compile);
    setCheck('#paper-clean', prefs.clean);
    const card = prefs.card && typeof prefs.card === 'object' ? prefs.card : {};
    setValue('#card-title', card.title);
    setValue('#card-start', card.start);
    setValue('#card-points', card.points);
    setValue('#card-minutes', card.minutes);
    setValue('#card-min-answer', card.minAnswer);
    setValue('#card-answer-pages', card.answerPages);
    setCheck('#card-force-next', card.forceNext);
    setValue('#card-id-grid', card.idGrid, ['first', 'all', 'none']);
    setCheck('#card-answer', card.answer);
    if (card.answer === true) $('#card-answer')?.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /* ----------------- 决策 1：筛选选择集（只读解析 / 跨页） ----------------- */
  const CARD_BATCH_LIMIT = 100;
  const SELECTION_DEBOUNCE = 300;
  let filterCountTimer = 0;
  let filterCountToken = 0;
  let bankFilterCount = null;
  let bankFilterCountLoading = false;
  let cardAnswerPrev = null;

  function snapshotCurrentFilters() {
    const f = state.filters;
    return {
      type: f.type || 'all',
      track: [...(f.track ?? [])], stage: [...(f.stage ?? [])], kind: [...(f.kind ?? [])], review: [...(f.review ?? [])],
      knowledgeGroups: [...(f.knowledgeGroups ?? [])], catalog: [...(f.catalog ?? [])], sources: [...(f.sources ?? [])],
      paperId: f.paperId || '', search: f.search || ''
    };
  }
  function filtersSignature(filters) {
    const arr = (value) => [...(value ?? [])].map(String).sort();
    return JSON.stringify({
      type: filters.type || 'all',
      track: arr(filters.track), stage: arr(filters.stage), kind: arr(filters.kind), review: arr(filters.review),
      knowledgeGroups: arr(filters.knowledgeGroups), catalog: arr(filters.catalog), sources: arr(filters.sources),
      paperId: filters.paperId || '', search: String(filters.search || '').trim()
    });
  }
  function selectionFilterPayload(snapshot) {
    const f = {};
    const s = snapshot ?? {};
    if (String(s.search ?? '').trim() !== '') f.q = String(s.search).trim();
    if (s.type && s.type !== 'all') f.types = s.type;
    if (Array.isArray(s.track) && s.track.length) f.tracks = s.track;
    if (Array.isArray(s.stage) && s.stage.length) f.stages = s.stage;
    if (Array.isArray(s.kind) && s.kind.length) f.kinds = s.kind;
    if (Array.isArray(s.review) && s.review.length) f.reviews = s.review;
    if (Array.isArray(s.knowledgeGroups) && s.knowledgeGroups.length) f.knowledgeGroups = s.knowledgeGroups;
    if (Array.isArray(s.catalog) && s.catalog.length) f.catalog = s.catalog;
    if (Array.isArray(s.sources) && s.sources.length) f.sources = s.sources;
    if (s.paperId) {
      const paper = (state.filterTrees.papers?.paperTree?.nodes ?? []).find((node) => node.id === s.paperId && node.type === 'paper');
      if (paper?.ids?.length) f.ids = paper.ids;
    }
    return f;
  }
  function resolveSelectionRequest(body) {
    return bankJsonWithTimeout(`${API_V2}/selection/resolve`, { method: 'POST', body });
  }
  function selectionIsStale() {
    return Boolean(state.selection) && state.selection.signature !== filtersSignature(state.filters);
  }
  function updateBankSelectionButtons() {
    const selectBtn = $('#bank-select-filtered');
    const exportBtn = $('#bank-export-filtered');
    const loading = bankFilterCountLoading || bankFilterCount === null;
    const n = loading ? 0 : bankFilterCount;
    if (selectBtn) {
      selectBtn.disabled = loading || n <= 0;
      selectBtn.textContent = loading ? '全选筛选结果（统计中…）' : `全选筛选结果（${formatNumber(n)} 题）`;
    }
    if (exportBtn) exportBtn.disabled = loading || n <= 0;
  }
  function scheduleFilterCount() {
    if (pb4IsStudent()) return; // CR-21：学生不做筛选计数解析
    window.clearTimeout(filterCountTimer);
    bankFilterCountLoading = true;
    bankFilterCount = null;
    updateBankSelectionButtons();
    const snapshot = snapshotCurrentFilters();
    const signature = filtersSignature(snapshot);
    filterCountTimer = window.setTimeout(async () => {
      const token = ++filterCountToken;
      try {
        const result = await resolveSelectionRequest({ mode: 'filter', filter: selectionFilterPayload(snapshot), countOnly: true });
        if (token !== filterCountToken) return;
        bankFilterCount = result.ok === true ? Number(result.total) || 0 : 0;
      } catch {
        if (token === filterCountToken) bankFilterCount = 0;
      } finally {
        if (token === filterCountToken) {
          bankFilterCountLoading = false;
          updateBankSelectionButtons();
          renderSelectionBar();
          syncExportRun();
        }
      }
      if (signature !== filtersSignature(state.filters)) scheduleFilterCount();
    }, SELECTION_DEBOUNCE);
  }
  function renderSelectionBar() {
    const node = $('#bank-filter-selection');
    if (!node) return;
    const selection = state.selection;
    if (!selection) { node.hidden = true; node.innerHTML = ''; return; }
    const stale = selection.signature !== filtersSignature(state.filters);
    const pre = selection.precheck;
    let preHtml = '';
    if (pre) {
      const missing = (pre.missingIds ?? []).length;
      const warnings = Array.isArray(pre.warnings) ? pre.warnings : [];
      preHtml = `<div class="bank-selection-precheck">预检：共 ${formatNumber(pre.total ?? selection.count)} 题 · 缺失 ${missing}${pre.duplicates ? ` · 重复 ${pre.duplicates}` : ''}${warnings.length ? ` · 警告 ${warnings.length} 条：${escapeHtml(warnings.slice(0, 3).join('；'))}${warnings.length > 3 ? '…' : ''}` : ''}</div>`;
    }
    node.hidden = false;
    node.innerHTML = `<div class="bank-selection-row">
      <strong>已选当前筛选 ${formatNumber(selection.count)} 题（跨页）${stale ? ` · <span class="is-warn">筛选条件已变化，请重新统计</span>` : ''}</strong>
      <button class="btn btn--ghost btn--sm" type="button" data-selection-action="preview">查看预检</button>
      <button class="btn btn--ghost btn--sm" type="button" data-selection-action="project">导出工程</button>
      <button class="btn btn--ghost btn--sm" type="button" data-selection-action="cards">导出答题卡</button>
      <button class="btn btn--ghost btn--sm" type="button" data-selection-action="add-cart">全部加入试题栏</button>
      ${stale ? '<button class="btn btn--primary btn--sm" type="button" data-selection-action="refresh">重新统计</button>' : ''}
      <button class="btn btn--ghost btn--sm" type="button" data-selection-action="cancel">取消全选</button>
    </div>${preHtml}`;
  }
  async function buildFilterSelection({ full = false } = {}) {
    const snapshot = snapshotCurrentFilters();
    const signature = filtersSignature(snapshot);
    const result = await resolveSelectionRequest({ mode: 'filter', filter: selectionFilterPayload(snapshot), ...(full ? {} : { countOnly: true }) });
    if (result.ok !== true) throw new Error(result.message || '统计筛选结果失败');
    const count = Number(result.total) || 0;
    state.selection = { mode: 'filter', snapshot, signature, count, precheck: full ? result : null };
    bankFilterCount = count;
    bankFilterCountLoading = false;
    renderSelectionBar();
    updateBankSelectionButtons();
    syncExportRun();
    return state.selection;
  }
  async function fullSelectionResolve() {
    const selection = state.selection;
    if (!selection) return null;
    const result = await resolveSelectionRequest({ mode: 'filter', filter: selectionFilterPayload(selection.snapshot) });
    if (result.ok !== true) throw new Error(result.message || '读取筛选结果失败');
    selection.precheck = result;
    selection.count = Number(result.total) || 0;
    renderSelectionBar();
    return result;
  }
  async function addSelectionToCart() {
    const selection = state.selection;
    if (!selection) { showToast('还没有选择筛选结果'); return; }
    try {
      let result = selection.precheck && Array.isArray(selection.precheck.items) ? selection.precheck : await fullSelectionResolve();
      if (!result) return;
      const byId = new Map(state.bank.items.map((item) => [item.id, item]));
      let added = 0;
      for (const entry of result.items ?? []) {
        if (!entry?.id || entry.exists === false) continue;
        if (state.cart.has(entry.id)) continue;
        state.cart.add(entry.id);
        const meta = byId.get(entry.id);
        if (meta) state.cartData.set(entry.id, meta);
        added += 1;
      }
      // 一次合并写入 localStorage + 一次渲染（不逐题 toggleCart）
      writeCart();
      renderBank();
      syncCartUI();
      showToast(`已全部加入试题栏（新增 ${added} 题，共 ${state.cart.size} 题）`);
    } catch (error) { showToast(`加入试题栏失败：${error?.message ?? error}`); }
  }

  async function handleSelectionAction(action) {
    if (action === 'cancel') {
      state.selection = null;
      renderSelectionBar();
      syncExportRun();
      showToast('已取消筛选选择');
      return;
    }
    if (action === 'refresh') {
      try {
        await buildFilterSelection({ full: false });
        showToast(`已重新统计：${state.selection?.count ?? 0} 题`);
      } catch (error) { showToast(`重新统计失败：${error?.message ?? error}`); }
      return;
    }
    if (!state.selection) { showToast('还没有选择筛选结果'); return; }
    if (action === 'preview') {
      try { await fullSelectionResolve(); showToast('预检结果已显示在列表顶部'); }
      catch (error) { showToast(`预检失败：${error?.message ?? error}`); }
      return;
    }
    if (action === 'project') { openDrawer('export'); setExportMode('project'); return; }
    if (action === 'cards') { openDrawer('export'); setExportMode('cards'); return; }
    if (action === 'add-cart') { await addSelectionToCart(); }
  }

  /** 当前导出选择源：优先筛选选择集（决策 1），否则试题栏。 */
  function exportSelection() {
    const selection = state.selection;
    if (selection) {
      const stale = selection.signature !== filtersSignature(state.filters);
      return { kind: 'filter', count: selection.count, stale, selection };
    }
    return { kind: 'cart', count: state.cart.size, stale: false, selection: null };
  }

  /** 导出按钮可用性：selection 驱动；条件出卡时试题栏/选择集可为空。 */
  function syncExportRun() {
    const mode = exportMode();
    const conditionMode = mode === 'cards' && cardSource() === 'filter' && !state.selection;
    const current = exportSelection();
    const count = $('#export-count');
    const label = $('#export-count-label');
    if (conditionMode) {
      if (count) count.textContent = `按条件 · 上限 ${$('#card-filter-limit')?.value || 10}`;
      if (label) label.textContent = '卡片来源';
    } else {
      if (count) count.textContent = `${formatNumber(current.count)} 题`;
      if (label) label.textContent = current.kind === 'filter' ? '当前筛选' : (mode === 'cards' ? '已选题目' : '已选题目');
    }
    // 抽屉顶部来源 + 快照失效提示
    const source = $('#export-source');
    if (source) {
      if (current.kind === 'filter') {
        const stale = current.stale;
        source.innerHTML = `<span>来源：当前筛选（${formatNumber(current.count)} 题）</span>${stale ? '<span class="is-warn">筛选条件已变化，请重新统计</span><button class="btn btn--ghost btn--sm" type="button" data-selection-action="refresh">重新统计</button>' : ''}`;
      } else if (conditionMode) {
        source.innerHTML = '<span>来源：按条件出卡</span>';
      } else {
        source.innerHTML = `<span>来源：试题栏（${formatNumber(state.cart.size)} 题）</span>`;
      }
    }
    const run = $('#export-run');
    const cardLimitHint = $('#card-limit-hint');
    let disabled = false;
    let limitMessage = '';
    if (current.kind === 'filter' && current.stale) disabled = true;
    else if (conditionMode) disabled = false;
    else if (current.count === 0) disabled = true;
    else if (mode === 'cards' && current.count > CARD_BATCH_LIMIT) {
      disabled = true;
      limitMessage = `单批答题卡最多 ${CARD_BATCH_LIMIT} 题，当前 ${current.count} 题（超出 ${current.count - CARD_BATCH_LIMIT} 题），请减少题目后重试；工程导出不受此限制。`;
    }
    if (run) run.disabled = disabled;
    if (cardLimitHint) { cardLimitHint.hidden = limitMessage === ''; cardLimitHint.textContent = limitMessage; }
  }

  function setExportMode(mode) {
    const next = mode === 'cards' ? 'cards' : 'project';
    // 切换导出类型时归档/清空上次结果，避免旧结果残留被误读
    if (exportMode() !== next) {
      const box = $('#export-result');
      if (box) { box.hidden = true; box.innerHTML = ''; box.className = 'export-result'; }
    }
    $$('[data-export-mode]').forEach((button) => {
      const active = button.dataset.exportMode === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    $$('[data-export-mode-panel]').forEach((panel) => { panel.hidden = panel.dataset.exportModePanel !== next; });
    const groupRow = $('[data-export-summary="project"]');
    if (groupRow) groupRow.hidden = next === 'cards';
    const run = $('#export-run');
    if (run) run.innerHTML = next === 'cards' ? `${ICON('image')}生成答题卡` : `${ICON('download')}导出工程`;
    const fine = $('#export-fineprint');
    if (fine) {
      fine.textContent = next === 'cards'
        ? '一题一卡，A4 版式；生成后可在这里下载合并 PDF，也可去「判卷 → 出卡」查看批次。'
        : '工程自包含：cls / sty / 页眉 logo / 题图都会拷进 build/ 下的新目录。';
    }
    syncExportRun();
  }

  function setCardSource() {
    // 题库只保留「从试题栏」出卡：按条件选题（filter）为测试用能力，界面入口已隐去。
    $$('[data-card-source-panel]').forEach((panel) => { panel.hidden = panel.dataset.cardSourcePanel !== 'cart'; });
    syncExportRun();
  }

  function setDrawerTab(tab) {
    const next = tab === 'export' ? 'export' : 'cart';
    state.drawerTab = next;

    $$('[data-drawer-tab]').forEach((button) => {
      const active = button.dataset.drawerTab === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });

    $$('[data-drawer-panel]').forEach((panel) => { panel.hidden = panel.dataset.drawerPanel !== next; });

    const title = $('#drawer-title');
    if (title) title.textContent = next === 'export' ? '导出试卷' : '试题栏';
  }

  function openDrawer(tab = 'cart') {
    const drawer = $('#cart-drawer');
    const scrim = $('#drawer-scrim');
    if (!drawer) return;

    window.clearTimeout(closeTimer);
    state.drawerOpen = true;
    setDrawerTab(tab);
    syncExportRun();
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    if (scrim) scrim.hidden = false;
    const launcher = $('#cart-launcher');
    if (launcher) launcher.classList.add('is-hidden');
  }

  function closeDrawer(options = {}) {
    hideTrayPreview();
    const drawer = $('#cart-drawer');
    const scrim = $('#drawer-scrim');
    if (!drawer) return;

    state.drawerOpen = false;
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => {
      if (scrim) scrim.hidden = true;
    }, 460);

    const launcher = $('#cart-launcher');
    if (launcher) launcher.classList.toggle('is-hidden', state.space !== 'bank' || state.cart.size === 0);
    if (!options.silent && state.cart.size === 0) {
      // 不在这里弹提示：清空动作本身已经给过反馈。
    }
  }

  /* ------------------------------------------------------------------ */
  /* 入库共用：轨道 / 阶段 / 出处选项（维护面板、批量编辑、智能入库共用）  */
  /* ------------------------------------------------------------------ */

  const INTAKE_TRACKS = ['高考', '竞赛', '强基', '自编'];
  const INTAKE_STAGES = {
    高考: ['一轮', '二轮', '三轮/套卷', '专题'],
    竞赛: ['预赛', '复赛-理论', '复赛-实验', '决赛-理论', '决赛-实验', '集训队', '模拟'],
    强基: ['笔试', '面试', '专题'],
    自编: ['专题', '套卷']
  };
  const INTAKE_ORIGIN = {
    竞赛: [['contest', '赛事'], ['year', '年份'], ['round', '轮次'], ['section', '题号']],
    default: [['year', '年份'], ['region', '地区'], ['paper', '卷名'], ['no', '题号']]
  };


  function bindGlobalEvents() {
    document.querySelectorAll('dialog.meta-modal-mask').forEach((dialog) => {
      dialog.addEventListener('cancel', (event) => event.preventDefault());
    });
    $('#home-clock')?.addEventListener('click', openClock);
    $('#home-clock')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openClock(); }
    });
    $('#clock-close')?.addEventListener('click', closeClock);
    $('#clock-config-toggle')?.addEventListener('click', () => {
      const config = $('#clock-config'); if (!config) return;
      config.hidden = !config.hidden;
      if (!config.hidden) {
        const target = $('#clock-config-target'); if (target) target.value = clockState.target;
        const template = $('#clock-config-template'); if (template) template.value = clockState.template;
        const label = $('#clock-config-label'); if (label) label.value = clockState.label;
      }
    });
    $('#clock-quote')?.addEventListener('click', (event) => { event.stopPropagation(); randomClockQuote(); });
    $('#clock-overlay')?.addEventListener('click', (event) => {
      if (!clockState.open) return;
      if (event.target.closest('.clock-config, .clock-actions, .clock-close, .clock-quote')) return;
      clockBlessing(event.clientX, event.clientY);
    });
    document.addEventListener('keydown', (event) => {
      if (!clockState.open || event.key !== ' ') return;
      if (event.target.closest?.('input, textarea, select')) return;
      event.preventDefault(); randomClockQuote();
    });
    $('#clock-config-close')?.addEventListener('click', () => { const config = $('#clock-config'); if (config) config.hidden = true; });
    document.querySelectorAll('[data-clock-preset]').forEach((button) => button.addEventListener('click', () => {
      const minutes = Number(button.dataset.clockPreset) || 0;
      const target = new Date(Date.now() + minutes * 60000);
      clockState.target = clockLocalAt(target);
      clockState.start = clockLocalNow();
      clockState.finishedNotified = false;
      saveClockConfig(); updateClockOverlay();
      const field = $('#clock-config-target'); if (field) field.value = clockState.target;
    }));
    $('#clock-custom-apply')?.addEventListener('click', () => {
      const minutes = Number($('#clock-custom-minutes')?.value || 0);
      if (!Number.isFinite(minutes) || minutes <= 0) { showToast('请输入大于 0 的分钟数'); return; }
      const target = new Date(Date.now() + minutes * 60000);
      clockState.target = clockLocalAt(target);
      clockState.start = clockLocalNow();
      clockState.finishedNotified = false;
      saveClockConfig(); updateClockOverlay();
      const field = $('#clock-config-target'); if (field) field.value = clockState.target;
    });
    $('#clock-config-save')?.addEventListener('click', () => {
      const target = $('#clock-config-target')?.value ?? '';
      const start = target === '' ? '' : clockLocalNow();
      const template = ($('#clock-config-template')?.value ?? '').trim() || clockTemplateDefault;
      const label = ($('#clock-config-label')?.value ?? '').trim() || '决赛';
      clockState.target = target; clockState.start = start; clockState.template = template; clockState.label = label;
      clockState.finishedNotified = false; saveClockConfig(); updateClockOverlay();
      const config = $('#clock-config'); if (config) config.hidden = true;
    });
    $('#clock-config-clear')?.addEventListener('click', () => {
      clockState.target = ''; clockState.start = ''; clockState.label = '决赛'; clockState.template = clockTemplateDefault; saveClockConfig(); updateClockOverlay();
      const target = $('#clock-config-target'); if (target) target.value = '';
      const config = $('#clock-config'); if (config) config.hidden = true;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && clockState.open) { event.preventDefault(); closeClock(); }
    });
    document.addEventListener('click', (event) => {
      const favoriteButton = event.target.closest('[data-tool-fav]');
      if (favoriteButton) { event.preventDefault(); event.stopPropagation(); toggleFavorite(favoriteButton.dataset.toolFav); return; }
      const quick = event.target.closest('[data-quick-tool]');
      if (quick) { openQuickTool(quick.dataset.quickTool); return; }
      const dagua = event.target.closest('[data-dagua-tool]');
      if (dagua) { openQuickTool(dagua.dataset.daguaTool === 'format' ? 'format' : dagua.dataset.daguaTool); return; }
      if (event.target.closest('[data-quick-tool-close]')) { closeQuickTool(); return; }
      if (event.target.closest('[data-storage-open]')) { openStorage(); return; }
      if (event.target.closest('[data-storage-close]')) { closeStorage(); return; }
      if (event.target.closest('[data-jobs-open]')) { openJobs(); return; }
      if (event.target.closest('[data-jobs-close]')) { closeJobs(); return; }
      if (event.target.closest('[data-catalog-editor-open]')) { openCatalogEditor(); return; }
      if (event.target.closest('[data-job-detail-close]')) { closeJobDetail(); return; }
      if (event.target.closest('[data-pdf2img-open]')) { openPdf2Img(); return; }
      if (event.target.closest('[data-pdf2img-close]')) { closePdf2Img(); return; }
      if (event.target.closest('[data-layout-test-open]')) { openLayoutTest(); return; }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest('button, a, input, select, textarea')) return;
      const target = event.target.closest('article.tool-card[role="button"], .stat-card[data-goto]');
      if (!target) return;
      event.preventDefault();
      target.click();
    });

    $('#quick-docx-file')?.addEventListener('change', (event) => {
      quickTool.file = event.target.files?.[0] ?? null;
      const run = $('#quick-docx-run');
      if (run) run.disabled = !quickTool.file;
      quickToolSetText('#quick-docx-state', quickTool.file ? quickTool.file.name : '等待文件');
    });
    $('#quick-pdf-file')?.addEventListener('change', (event) => {
      quickTool.file = event.target.files?.[0] ?? null;
      const run = $('#quick-pdf-run');
      if (run) run.disabled = !quickTool.file;
      quickToolSetText('#quick-pdf-state', quickTool.file ? quickTool.file.name : '等待文件');
    });
    $('#quick-docx-run')?.addEventListener('click', () => { void quickDocxRun(); });
    $('#jobs-refresh')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, () => refreshJobs(true)); });
    $('#jobs-modal')?.addEventListener('cancel', (event) => { event.preventDefault(); closeJobs(); });
    $('#jobs-modal')?.addEventListener('close', () => { clearJobsRuntime(); });
    $('#storage-modal')?.addEventListener('cancel', (event) => { event.preventDefault(); closeStorage(); });

    $('#storage-snapshot')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      const result = await apiJson(`${API_V2}/storage/snapshots`, { method: 'POST' });
      if (result.ok !== true) { window.alert(result.error || result.message || '快照失败'); return; }
      showToast('快照已创建');
      await refreshStorage();
    }); });
    document.querySelectorAll('[data-storage-tab]').forEach((button) => button.addEventListener('click', () => activateStorageTab(button.dataset.storageTab)));
    $('#storage-files-refresh')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => { await Promise.all([refreshStorageFiles(storageFilesState.path, storageFilesState.page), refreshStorageTrash()]); }); });
    $('#storage-files-up')?.addEventListener('click', () => { const parts = storageFilesState.path.split('/').filter(Boolean); parts.pop(); void refreshStorageFiles(parts.join('/')); });
    $('#storage-files-reveal')?.addEventListener('click', () => { void storageFileAction('reveal', ''); });
    $('#storage-files-path')?.addEventListener('click', (event) => { const button = event.target.closest('[data-file-path]'); if (button) void refreshStorageFiles(button.dataset.filePath); });
    for (const id of ['#storage-files-pager-top', '#storage-files-pager-bottom']) $(id)?.addEventListener('click', (event) => { const button = event.target.closest('[data-file-page]'); if (!button || button.disabled) return; void refreshStorageFiles(storageFilesState.path, Number(button.dataset.filePage)).then(() => scrollListToTop('#storage-files-list')); });
    for (const id of ['#storage-files-pager-top', '#storage-files-pager-bottom']) $(id)?.addEventListener('change', (event) => { const select = event.target.closest('[data-file-page-size]'); if (!select) return; storageFilesState.pageSize = Number(select.value); void refreshStorageFiles(storageFilesState.path, 1).then(() => scrollListToTop('#storage-files-list')); });
    $('#storage-files-list')?.addEventListener('click', (event) => {
      if (event.target.closest('[data-file-retry]')) { const retry = storageFilesState.retry || { path: storageFilesState.path, page: storageFilesState.page }; void refreshStorageFiles(retry.path, retry.page); return; }
      const button = event.target.closest('[data-file-enter],[data-file-download],[data-file-rename],[data-file-reveal],[data-file-lock],[data-file-delete]'); if (!button) return;
      const name = button.dataset.fileEnter || button.dataset.fileDownload || button.dataset.fileRename || button.dataset.fileReveal || button.dataset.fileLock || button.dataset.fileDelete;
      const action = button.dataset.fileEnter ? 'enter' : button.dataset.fileDownload ? 'download' : button.dataset.fileRename ? 'rename' : button.dataset.fileReveal ? 'reveal' : button.dataset.fileLock ? 'lock' : 'delete';
      void storageFileAction(action, name);
    });
    $('#storage-files-list')?.addEventListener('dblclick', (event) => { if (event.target.closest('[data-file-enter],[data-file-download],[data-file-rename],[data-file-reveal],[data-file-lock],[data-file-delete],[data-file-retry]')) return; const row = event.target.closest('[data-file-entry]'); if (!row) return; const name = row.dataset.fileEntry; const entry = storageFilesState.entries.find((item) => item.name === name); if (!entry) return; void storageFileAction(entry.type === 'dir' ? 'enter' : 'download', name); });
    $('#storage-files-trash')?.addEventListener('click', async (event) => {
      const restore = event.target.closest('[data-file-trash-restore]'); const purge = event.target.closest('[data-file-trash-purge]'); if (!restore && !purge) return;
      const id = restore?.dataset.fileTrashRestore || purge?.dataset.fileTrashPurge;
      if (!window.confirm(restore ? '恢复这个文件？' : '彻底删除？不可恢复。')) return;
      const result = await withButtonBusy(restore || purge, async () => apiJson(`${API_V2}/storage/files/trash/${restore ? 'restore' : 'purge'}`, { method: 'POST', body: { trashId: id } }));
      if (result?.ok !== true) { window.alert(result?.error || result?.message || '操作失败'); return; }
      showToast(restore ? '已恢复' : '已彻底删除');
      await Promise.all([refreshStorageTrash(), refreshStorageFiles(storageFilesState.path, storageFilesState.page)]);
      void refreshStorage({ silent: true });
    });
    $('#storage-save-rules')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      const settings = {
        autoCleanup: Boolean($('#storage-auto-cleanup')?.checked),
        autoSnapshot: Boolean($('#storage-auto-snapshot')?.checked),
        quotaBytes: Math.max(1, Number($('#storage-quota-gb')?.value || 10)) * 1024 ** 3,
        retention: {
          doneDays: Number($('#storage-retention-done')?.value || 30),
          failedDays: Number($('#storage-retention-failed')?.value || 14),
          cancelledDays: Number($('#storage-retention-cancelled')?.value || 7),
          trashDays: Number($('#storage-retention-trash')?.value || 7),
          buildDays: Number($('#storage-retention-build')?.value || 30),
          cardDays: Number($('#storage-retention-card')?.value || 30),
          previewDays: storageState.data?.settings?.retention?.previewDays ?? 7,
          inboxDoneDays: storageState.data?.settings?.retention?.inboxDoneDays ?? 30
        }
      };
      const result = await apiJson(`${API_V2}/storage/settings`, { method: 'POST', body: settings });
      if (result.ok !== true) { window.alert(result.error || result.message || '保存失败'); return; }
      showToast('存储规则已保存');
      await refreshStorage();
    }); });
    const cleanupTaskSummary = (result) => {
      const parts = [];
      if (result.jobs) parts.push(`工具任务 ${result.jobs}`);
      if (result.judgeJobs) parts.push(`判卷 ${result.judgeJobs}`);
      if (result.judgeKeys) parts.push(`整卷解析 ${result.judgeKeys}`);
      if (result.oneStep) parts.push(`智能入库 ${result.oneStep}`);
      if (result.solveDraft) parts.push(`快速求解 ${result.solveDraft}`);
      if (result.scans) parts.push(`答题卡扫描 ${result.scans}`);
      return parts.length ? parts.join(' / ') : '0 任务';
    };
    $('#storage-cleanup-preview-tasks')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      const result = await apiJson(`${API_V2}/storage/cleanup/preview`, { method: 'POST' });
      if (result.ok !== true) { window.alert(result.error || result.message || '清理预览失败'); return; }
      const locked = Number(result.skippedLocked) > 0 ? `（${result.skippedLocked} 项被锁定跳过）` : '';
      setStorageHint(`将清理 ${cleanupTaskSummary(result)} / ${formatBytes(result.bytes ?? 0)}${locked}`);
    }); });
    $('#storage-cleanup-tasks')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      if (!window.confirm('执行任务与缓存清理？')) return;
      const result = await apiJson(`${API_V2}/storage/cleanup`, { method: 'POST' });
      if (result.ok !== true) { window.alert(result.error || result.message || '清理失败'); return; }
      const failed = Array.isArray(result.failed) && result.failed.length > 0 ? ` · ${result.failed.length} 项失败` : '';
      setStorageHint(`已清理 ${cleanupTaskSummary(result)} / ${formatBytes(result.bytes ?? 0)}${failed}`);
      await refreshStorage();
    }); });
    $('#storage-cleanup-preview')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      const result = await apiJson(`${API_V2}/storage/cleanup/preview`, { method: 'POST' });
      if (result.ok !== true) { window.alert(result.error || result.message || '清理预览失败'); return; }
      setStorageHint(`将清理 ${cleanupTaskSummary(result)} / ${result.preview ?? 0} 预览 / ${result.build ?? 0} 导出工程 / ${result.cards ?? 0} 答题卡 / ${formatBytes(result.bytes ?? 0)}`);
    }); });
    $('#storage-cleanup')?.addEventListener('click', (event) => { void withButtonBusy(event.currentTarget, async () => {
      if (!window.confirm('执行清理？运行中任务和固定任务不会删除。')) return;
      const result = await apiJson(`${API_V2}/storage/cleanup`, { method: 'POST' });
      if (result.ok !== true) { window.alert(result.error || result.message || '清理失败'); return; }
      const failed = Array.isArray(result.failed) && result.failed.length > 0 ? ` · ${result.failed.length} 项失败` : '';
      setStorageHint(`已清理 ${cleanupTaskSummary(result)} / ${result.build ?? 0} 导出工程 / ${result.cards ?? 0} 答题卡 / ${formatBytes(result.bytes ?? 0)}${failed}`);
      await refreshStorage();
    }); });
    const cleanupScope = async (button, scope, label) => {
      if (!window.confirm(`清理${label}？该操作不可撤销。`)) return;
      await withButtonBusy(button, async () => {
        const result = await apiJson(`${API_V2}/storage/cleanup`, { method: 'POST', body: { scope, days: 0 } });
        if (result.ok !== true) { window.alert(result.error || result.message || '清理失败'); return; }
        setStorageHint(`已清理${label}：${result.items ?? 0} 项 · ${formatBytes(result.bytes ?? 0)}`);
        await refreshStorage();
      });
    };
    $('#storage-clean-drafts')?.addEventListener('click', (event) => { void cleanupScope(event.currentTarget, 'drafts', '草稿箱'); });
    $('#storage-clean-preview')?.addEventListener('click', (event) => { void cleanupScope(event.currentTarget, 'preview', '预览缓存'); });
    $('#storage-clean-build')?.addEventListener('click', (event) => { void cleanupScope(event.currentTarget, 'build', '导出工程'); });
    $('#storage-manual-clean')?.addEventListener('click', (event) => { void (async () => {
      const scope = $('#storage-manual-scope')?.value || 'build';
      const labels = { build: '导出工程', cards: '答题卡批次', drafts: '草稿', preview: '预览缓存' };
      if (!window.confirm(`按配置保留期清理「${labels[scope] || scope}」过期内容？（到期项先移入回收站）`)) return;
      await withButtonBusy(event.currentTarget, async () => {
        const result = await apiJson(`${API_V2}/storage/cleanup`, { method: 'POST', body: { scope } });
        if (result.ok !== true) { window.alert(result.message || result.error || '清理失败'); return; }
        setStorageHint(`已清理 ${labels[scope] || scope}：${result.items ?? 0} 项 · ${formatBytes(result.bytes ?? 0)}`);
        await refreshStorage();
      });
    })(); });
    $('#jobs-search')?.addEventListener('input', (event) => {
      const value = event.target.value;
      if (value === jobsState.query) return;
      jobsState.query = value; jobsState.page = 1;
      window.clearTimeout(jobsState.searchTimer);
      jobsState.searchTimer = window.setTimeout(() => { jobsState.searchTimer = 0; renderJobs(jobsState.all); }, 120);
    });
    $('#jobs-pagination')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-jobs-page]'); if (!button || button.disabled) return;
      jobsState.page = Math.max(1, Number(button.dataset.jobsPage) || 1);
      renderJobs(jobsState.all);
      scrollListToTop('#jobs-list');
    });
    $('#jobs-tool-filter')?.addEventListener('change', (event) => { jobsState.tool = event.target.value; jobsState.page = 1; renderJobs(jobsState.all); });
    document.querySelectorAll('[data-job-filter]').forEach((button) => button.addEventListener('click', () => {
      document.querySelectorAll('[data-job-filter]').forEach((node) => node.classList.toggle('is-active', node === button));
      jobsState.filter = button.dataset.jobFilter; jobsState.page = 1;
      renderJobs(jobsState.all);
    }));
    $('#quick-docx-copy')?.addEventListener('click', () => {
      const images = quickTool.docxJob?.result?.images ?? quickTool.docxJob?.images ?? [];
      if (!images.length) { showToast('还没有可复制的图片片段'); return; }
      copyTextToClipboard(images.map((image) => `% ${image.file}\n${image.snippet}`).join('\n\n'), '片段');
    });
    $('#quick-docx-preview')?.addEventListener('click', () => { if (quickTool.docxJob?.outputUrls?.preview) window.open(quickTool.docxJob.outputUrls.preview, '_blank', 'noopener'); });
    $('#quick-docx-zip')?.addEventListener('click', () => { if (quickTool.docxJob?.zipUrl) void downloadUrl(quickTool.docxJob.zipUrl); });
    $('#quick-pdf-run')?.addEventListener('click', () => { void quickPdfRun(); });
    $('#quick-ocr-file')?.addEventListener('change', (event) => { quickTool.file = event.target.files?.[0] ?? null; void quickOcrCompress(quickTool.file); });
    $('#quick-ocr-paste')?.addEventListener('click', async () => {
      try {
        if (!navigator.clipboard?.read) throw new Error('当前浏览器不支持读取剪贴板');
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const type = item.types.find((value) => value.startsWith('image/'));
          if (!type) continue;
          const blob = await item.getType(type);
          await quickOcrCompress(new File([blob], `screenshot-${Date.now()}.png`, { type }));
          showToast('已粘贴截图，可以开始识别');
          return;
        }
        showToast('剪贴板里没有图片');
      } catch (error) { showToast(clipboardErrorText(error, '粘贴')); }
    });
    $('#quick-ocr-clear')?.addEventListener('click', () => { quickTool.ocrData = ''; quickTool.ocrJob = null; const img = $('#quick-ocr-preview'); if (img) { img.removeAttribute('src'); img.hidden = true; } const empty = $('#quick-ocr-empty'); if (empty) empty.hidden = false; const out = $('#quick-ocr-output'); if (out) out.value = ''; const run = $('#quick-ocr-run'); if (run) run.disabled = true; quickToolSetText('#quick-ocr-state', '等待图片'); renderOcrPreview(); });
    $('#quick-ocr-copy')?.addEventListener('click', () => { copyTextToClipboard($('#quick-ocr-output')?.value, '识别文本'); });
    $('#quick-ocr-format')?.addEventListener('click', () => { void quickOcrFormat(); });
    $('#quick-ocr-retry')?.addEventListener('click', () => { void quickOcrRecognize(); });
    $('#quick-ocr-output')?.addEventListener('input', () => { renderOcrPreview(); window.clearTimeout(quickTool.ocrSaveTimer); quickTool.ocrSaveTimer = window.setTimeout(() => { void quickOcrSave(); }, 500); });
    $('#quick-image-file')?.addEventListener('change', (event) => {
      quickTool.file = event.target.files?.[0] ?? null;
      quickTool.analysisJob = null;
      const preview = $('#quick-image-preview');
      if (preview) {
        if (quickTool.file) { preview.src = URL.createObjectURL(quickTool.file); preview.hidden = false; }
        else { preview.removeAttribute('src'); preview.hidden = true; }
      }
      const analyze = $('#quick-image-analyze'); if (analyze) analyze.disabled = !quickTool.file;
      const run = $('#quick-image-run'); if (run) run.disabled = true;
      const panel = $('#quick-image-analysis'); if (panel) panel.hidden = true;
      quickToolSetText('#quick-image-state', quickTool.file ? quickTool.file.name : '等待图片');
    });
    $('#quick-image-analyze')?.addEventListener('click', () => { void quickImageAnalyze(); });
    $('#quick-ocr-run')?.addEventListener('click', () => { void quickOcrRun(); });
    $('#quick-image-run')?.addEventListener('click', () => { void quickImageRun(); });
    $('#quick-columns-input')?.addEventListener('input', () => { quickColumnsRun(); });
    $('#quick-columns-ratio')?.addEventListener('change', () => { quickColumnsRun(); });
    $('#quick-columns-copy')?.addEventListener('click', () => { copyTextToClipboard($('#quick-columns-output')?.value, '结果'); });
    $('#quick-columns-paste')?.addEventListener('click', async () => {
      try {
        if (!navigator.clipboard?.readText) throw new Error('当前浏览器不支持读取剪贴板');
        const text = await navigator.clipboard.readText();
        if (!text) { showToast('剪贴板里没有文本'); return; }
        const input = $('#quick-columns-input'); if (input) input.value = text;
        quickColumnsRun();
        showToast(`已粘贴 ${text.length} 字`);
      } catch (error) { showToast(clipboardErrorText(error, '粘贴')); }
    });
    $('#quick-columns-swap')?.addEventListener('click', () => { const input = $('#quick-columns-input'); if (!input) return; const parts = input.value.split(/\n\s*\n/).filter((part) => part.trim()); if (parts.length < 2) return; input.value = parts.reverse().join('\n\n'); quickColumnsRun(); });
    $('#quick-columns-clear')?.addEventListener('click', () => { const input = $('#quick-columns-input'); const out = $('#quick-columns-output'); if (input) input.value = ''; if (out) out.value = ''; });
    $('#quick-format-run')?.addEventListener('click', () => { void quickFormatRun(); });
    $('#quick-format-copy')?.addEventListener('click', () => { copyTextToClipboard($('#quick-format-output')?.value, '结果'); });
    $('#quick-format-replace')?.addEventListener('click', () => { const out = $('#quick-format-output'); const input = $('#quick-format-input'); if (out?.value && input) input.value = out.value; });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !metaEdit.id) return;
      if (document.activeElement?.id === 'meta-kp-input') return;
      closeMetaEditor();
    });

  }

  /* ------------------------------------------------------------------ */
  /* 收集箱：inbox 监控 / OCR / 整理 / 拆题 / TeX 扫描                  */
  /* ------------------------------------------------------------------ */

  const texState = {
    scan: null,
    uploads: [],
    file: null,
    segments: [],
    selected: new Set(),
    matches: {},
    // 判重状态：idle 未判 / pending 判重中 / done 已判 / failed 判重失败。
    // 单列出来，避免把题型标签的"未判"误读成判重状态。
    judgeState: 'idle',
    busy: false,
    initialized: false
  };


  function texNotice(message, error = false) {
    const node = $('#tex-notice');
    if (!node) return;
    node.hidden = !message;
    node.textContent = message ?? '';
    node.classList.toggle('is-error', error === true);
  }

  function bindTexEvents() {
    // —— TeX ——
    $('#tex-scan')?.addEventListener('click', scanTexSource);
    $('#tex-upload')?.addEventListener('click', () => $('#tex-files')?.click());
    $('#tex-upload-dir')?.addEventListener('click', () => $('#tex-dir-files')?.click());
    // 两个入口共用同一处理：单文件选择 vs 整个文件夹（webkitdirectory，能带上 fig/ 子目录）。
    // rel 用 webkitRelativePath 保留目录层级，后端 saveTexUploads 据此还原，扫描即可按 fig/ 找到图。
    const handleTexFiles = async (event) => {
      const files = Array.from(event.target.files ?? []);
      const dirInput = event.target.id === 'tex-dir-files';
      const fromEntry = state.space === 'manage' && state.smartTab === 'entry';
      // 文件夹入口拿来的是整棵树：过滤掉隐藏文件与图片以外的无关二进制，但保留 .tex 与常见图片。
      const picked = dirInput
        ? files.filter((file) => /\.(tex|png|jpe?g|webp|gif|bmp|tiff?|pdf)$/i.test(file.name) && !file.name.startsWith('.'))
        : files;
      texState.uploads = [];
      for (const file of picked) {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ''));
          reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
          reader.readAsDataURL(file);
        });
        texState.uploads.push({ name: file.name, rel: file.webkitRelativePath || file.name, data });
      }
      event.target.value = '';
      if (texState.uploads.length > 0) await scanTexSource({ fromEntry });
      else if (fromEntry) showToast('没有选中 .tex 文件');
      else texNotice('没有选中 .tex 文件', true);
    };
    $('#tex-files')?.addEventListener('change', handleTexFiles);
    $('#tex-dir-files')?.addEventListener('change', handleTexFiles);
    $('#tex-file-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tex-file]');
      if (!button) return;
      const key = button.dataset.texFile;
      const file = texState.scan?.files?.find((entry) => texFileKey(entry) === key) ?? null;
      if (file) loadTexFile(file);
    });
    $('#tex-select-all')?.addEventListener('click', () => {
      const all = texState.segments.every((segment) => texState.selected.has(segment.index));
      texState.selected = new Set(all ? [] : texState.segments.map((segment) => segment.index));
      renderTexSegments();
    });
    $('#tex-segment-list')?.addEventListener('change', (event) => {
      const input = event.target.closest('[data-tex-segment]');
      if (!input) return;
      const index = Number(input.dataset.texSegment);
      if (input.checked) texState.selected.add(index);
      else texState.selected.delete(index);
      renderTexSegments();
    });
    $('#tex-auto-import')?.addEventListener('click', autoImportTexSegments);
  }

  async function scanTexSource(options = {}) {
    const fromEntry = options?.fromEntry === true;
    const dir = $('#tex-dir')?.value.trim() ?? '';
    if (dir === '' && texState.uploads.length === 0) {
      if (fromEntry) showToast('请选择包含 .tex 的文件夹');
      else texNotice('当前没有可扫描的文件夹，请点击左上角「返回入库」重新选择文件夹', true);
      return;
    }
    if (dir !== '') texState.uploads = [];
    texNotice('正在扫描…');
    let result;
    try {
      result = await apiJson(`${API_PREFIX}/tex-scan`, {
        method: 'POST',
        body: {
          dir,
          uploads: texState.uploads,
          recursive: true,
          excludeBackups: $('#tex-exclude-backups')?.checked !== false
        }
      });
    } catch (error) {
      result = { ok: false, message: `扫描失败：${error?.message ?? error}` };
    }
    if (result.ok !== true) {
      if (fromEntry) showToast(result.message || '扫描失败');
      else texNotice(result.message || '扫描失败', true);
      return;
    }
    const files = Array.isArray(result.files) ? result.files : [];
    texState.scan = result;
    texState.file = null;
    texState.segments = [];
    texState.selected = new Set();
    // 重新扫描时让上一次 loadTexFile 的在途响应失效
    texState.loadToken = (texState.loadToken ?? 0) + 1;
    renderTexFiles();
    const note = $('#tex-source-note');
    if (files.length === 0 && fromEntry) {
      // 入口页选择空目录：留在入口页，避免跳到空的 TeX 卡片。
      texState.scan = null;
      renderTexFiles();
      if (note) note.textContent = '还没有扫描';
      updateEntryResume();
      showToast('所选文件夹里没有找到 .tex 文件');
      return;
    }
    if (note) note.textContent = `${files.length} 个文件${(result.missing ?? []).length ? ` · 缺图 ${result.missing.length}` : ''}${result.truncated ? ' · 已截断' : ''}`;
    texNotice(`扫描到 ${files.length} 个文件`);
    if (fromEntry) setSmartTab('tex');
    if (files.length > 0) loadTexFile(files[0]);
  }

  // 文件唯一键：同名文件可能存在于多个子目录（file 只是文件名），必须用 path/rel 区分。
  function texFileKey(file) {
    return String(file?.path || file?.rel || file?.file || '');
  }

  // 文件所在目录 / 文件名：左栏按目录简单聚类，卡片只显示文件名并允许折行。
  function texFileDir(file) {
    const rel = String(file?.rel || file?.file || '');
    const at = rel.lastIndexOf('/');
    return at > 0 ? rel.slice(0, at) : '';
  }

  function texFileBaseName(file) {
    const rel = String(file?.rel || file?.file || '');
    const at = rel.lastIndexOf('/');
    return at >= 0 ? rel.slice(at + 1) : rel;
  }

  function renderTexFiles() {
    const list = $('#tex-file-list');
    if (!list) return;
    const files = texState.scan?.files ?? [];
    if (files.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">还没有文件。</p>';
      return;
    }
    const activeKey = texState.file ? texFileKey(texState.file) : '';
    // 按目录分组（保持扫描结果顺序）；同名文件在不同目录时也能一眼区分。
    const groups = new Map();
    for (const file of files) {
      const dir = texFileDir(file);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(file);
    }
    list.innerHTML = [...groups.entries()].map(([dir, groupFiles]) => `
      <section class="tex-file-group">
        <div class="tex-file-folder" title="${escapeHtml(dir || '根目录')}">
          <span class="tex-file-folder-path">${escapeHtml(dir || '根目录')}</span>
          <span class="tex-file-folder-count">${groupFiles.length}</span>
        </div>
        ${groupFiles.map((file) => {
          const key = texFileKey(file);
          const fullPath = file.rel ?? file.file;
          return `
          <button class="tex-file-item${activeKey !== '' && activeKey === key ? ' is-active' : ''}" type="button" data-tex-file="${escapeHtml(key)}" title="${escapeHtml(fullPath)}">
            <strong>${escapeHtml(texFileBaseName(file))}</strong>
            <small>${file.segments?.length ?? 0} 段${file.error ? ` · ${escapeHtml(file.error)}` : ''}</small>
          </button>`;
        }).join('')}
      </section>`).join('');
  }

  async function loadTexFile(file) {
    if (!file) return;
    // 快速连续点不同文件时，旧请求可能后返回：用序号丢弃过期响应，避免覆盖当前选中文件。
    const token = (texState.loadToken ?? 0) + 1;
    texState.loadToken = token;
    texState.file = file;
    renderTexFiles();
    setText('tex-current-file', file.rel ?? file.file);
    const result = await apiJson(`${API_PREFIX}/tex/file-bodies`, {
      method: 'POST',
      body: { dir: texState.scan?.dir ?? '', file: file.path ?? file.file }
    });
    if (token !== texState.loadToken) return;
    if (result.ok !== true) {
      texNotice(result.message || '读取文件正文失败', true);
      return;
    }
    // 后端在 /tex/file-bodies 里已把 found 的源图落到草稿预览目录，并随每段返回 assets/assetRoot。
    // 这里一并接上：texSegmentCards() 会按 scope=drafts 解析 ［图 N］ → 真图，
    // 不再像一键入库修复前那样把"扫描阶段还没草稿"误报成满屏"图 N 缺失"。
    const details = new Map((result.segments ?? []).map((segment) => [segment.index, segment]));
    texState.segments = (file.segments ?? []).map((segment) => {
      const detail = details.get(segment.index) ?? {};
      return {
        ...segment,
        body: detail.body ?? segment.teaser ?? '',
        assets: Array.isArray(detail.assets) ? detail.assets : segment.assets,
        assetRoot: detail.assetRoot ?? segment.assetRoot
      };
    });
    texState.selected = new Set(texState.segments.map((segment) => segment.index));
    texState.matches = {};
    texState.judgeState = 'pending';
    renderTexSegments();
    setText('tex-current-meta', `${texState.segments.length} 段 · 判重中…`);
    try {
      const similar = await apiJson(`${API_PREFIX}/similar`, {
        method: 'POST',
        body: { items: texState.segments.map((segment) => ({ key: String(segment.index), tex: segment.body })), threshold: 0.9 }
      });
      if (token !== texState.loadToken) return;
      if (similar.ok !== true) throw new Error(similar.message || similar.error || '判重失败');
      texState.matches = similar.matches ?? {};
      rememberSimilarItems(similar);
      texState.judgeState = 'done';
    } catch (error) {
      if (token !== texState.loadToken) return;
      // 判重失败不能伪装成"已判·无重复"：显式置 failed，卡片不打误导性的绿色标签。
      texState.matches = {};
      texState.judgeState = 'failed';
      texNotice(`判重失败：${error?.message ?? error}`, true);
    }
    renderTexSegments();
    const judgeText = texState.judgeState === 'done' ? '判重完成' : texState.judgeState === 'failed' ? '判重失败' : '判重中…';
    setText('tex-current-meta', `${texState.segments.length} 段 · ${judgeText}`);
  }

  function texSegmentCards(segments, { selected, matches = {}, checkboxAttr = 'data-tex-segment', judgeState = 'idle' } = {}) {
    return segments.map((segment) => {
      const isSelected = selected.has(segment.index);
      const hits = matches[String(segment.index)] ?? [];
      const dup = hits.length > 0 ? `<span class="dup-badge" data-dup-id="${escapeHtml(hits[0].id)}" title="相似度 ${(hits[0].score * 100).toFixed(0)}%">疑似 ${escapeHtml(hits[0].id)} · ${(hits[0].score * 100).toFixed(0)}%</span>` : '';
      // 判重状态单列：命中显示"疑似"，已判无命中显示"已判·无重复"，未判/失败分别标注。
      // 与题型标签彻底分开，杜绝"未判"被误读成判重状态。
      const judgeTag = hits.length > 0
        ? ''
        : judgeState === 'done'
          ? '<span class="tag tag--judge-ok" title="判重已完成，未发现相似度≥90%的题">已判·无重复</span>'
          : judgeState === 'failed'
            ? '<span class="tag tag--judge-fail" title="判重失败，请重试">判重失败</span>'
            : judgeState === 'pending'
              ? '<span class="tag tag--judge-pending">判重中…</span>'
              : '';
      const tex = String(segment.body ?? '');
      const wrapped = tex.includes('\\begin{djyproblem}') ? tex : `\\begin{djyproblem}\n${tex}\n\\end{djyproblem}`;
      // 一键入库的片段带 assets + 草稿 scope：让 ［图 N］ 解析到 drafts/<id>/fig/qN.png，
      // 不再因 item 无图而显示"图 N 缺失"。TeX 文件导入的片段无这些字段，行为不变。
      const previewItem = {
        id: `tex-${segment.index}`, excerpt: '',
        assets: Array.isArray(segment.assets) ? segment.assets : [],
        assetScope: segment.assetRoot ? 'drafts' : undefined,
        assetRoot: segment.assetRoot || undefined
      };
      // 图-题配对复核标记：needs-review 提示老师人工核对配图，不静默放行。
      const figMatch = segment.figureMatch;
      const figBadge = !figMatch || figMatch.state !== 'needs-review' ? ''
        : `<span class="tag tag--diff" title="配图由模型判定为低置信或未匹配，请核对图片是否属于本题">配图待复核</span>`;
      return `<article class="tex-segment-card${isSelected ? ' is-selected' : ''}">
        <label class="tex-segment-top"><input type="checkbox" ${checkboxAttr}="${segment.index}"${isSelected ? ' checked' : ''}><strong>第 ${segment.label ?? segment.index + 1} 段</strong><span class="tag tag--type">${escapeHtml(segment.type || '题型未标')}</span>${judgeTag}${figBadge}${dup}</label>
        <div class="tex-segment-preview">${renderQuestionBody(previewItem, wrapped)}</div>
      </article>`;
    }).join('');
  }

  function renderTexSegments() {
    const list = $('#tex-segment-list');
    if (!list) return;
    if (texState.segments.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">选择左侧一个 TeX 文件。</p>';
      return;
    }
    list.innerHTML = texSegmentCards(texState.segments, { selected: texState.selected, matches: texState.matches, judgeState: texState.judgeState });
    // 一键自动导入同样尊重勾选范围：无勾选段时禁用，避免"点了却什么都不做"。
    const auto = $('#tex-auto-import'); if (auto) auto.disabled = !texState.file || texState.selected.size === 0;
    setText('tex-current-meta', `${texState.segments.length} 段 · 已选 ${texState.selected.size}`);
  }

  async function autoImportTexSegments() {
    if (!texState.scan || !texState.file) { texNotice('先扫描并选择一个 TeX 文件', true); return; }
    if (texState.selected.size === 0) { texNotice('请先勾选要入库的题段', true); return; }
    const button = $('#tex-auto-import'); if (button) button.disabled = true;
    texNotice('正在暂存所选题目…');
    try {
      const indices = [...texState.selected].sort((a, b) => a - b);
      // 后端零改动：overwrite:true 让判重命中的段也进入暂存批次并携带 overwriteTarget，
      // 由编辑卡片展示「已重复」并让用户选择覆盖已有题或跳过重复；不再传轨道/阶段等批量字段。
      const body = {
        dir: texState.scan.dir,
        // 传相对路径：同名文件在多个子目录时后端按 rel 精确命中，且重扫上传后 rel 保持不变。
        file: texState.file.rel ?? texState.file.path ?? texState.file.file,
        threshold: 0.9,
        overwrite: true,
        staging: true,
        indices
      };
      if (texState.uploads.length > 0) body.uploads = texState.uploads;
      const result = await apiJson(`${API_PREFIX}/tex/auto-import`, { method: 'POST', body });
      if (result.ok !== true) throw new Error(result.message || '暂存失败');
      if (result.staged !== true || !result.batch?.id) {
        const missing = Number(result.figureMissing) || 0;
        const message = missing > 0
          ? `${missing} 道重复题因源文件缺图、题库原题有图被拦截，未进入暂存；请带 fig/ 重新选择文件夹`
          : '没有可暂存的题目';
        texNotice(message, true);
        showToast(message);
        return;
      }
      const stagedItems = Array.isArray(result.items) ? result.items : [];
      const dupCount = stagedItems.filter((item) => item?.overwriteTarget).length;
      texNotice(dupCount > 0
        ? `已暂存 ${stagedItems.length} 题（含 ${dupCount} 道重复题，请在编辑框选择覆盖或跳过），正在打开编辑确认框…`
        : `已暂存 ${stagedItems.length} 题，正在打开编辑确认框…`);
      showToast(dupCount > 0 ? `已暂存 ${stagedItems.length} 题，含 ${dupCount} 道重复题` : `已暂存 ${stagedItems.length} 题`);
      void loadStagingTrack();
      void openStagingBatch(result.batch.id);
    } catch (error) {
      texNotice(error?.message ?? String(error), true);
    } finally {
      if (button) button.disabled = !texState.file || texState.selected.size === 0;
    }
  }

  function initTex() {
    if (!texState.initialized) texState.initialized = true;
    renderTexFiles();
    renderTexSegments();
  }

  /* ------------------------------------------------------------------ */
  /* 设置：TeX 环境与 Ollama                                            */
  /* ------------------------------------------------------------------ */

  let environmentReady = false;

  function applyTotal(total) {
    if (!Number.isFinite(Number(total))) return;
    const value = Number(total);
    const stat = $('#stat-total');
    if (stat) stat.innerHTML = `${formatNumber(value)}<small>题</small>`;
    const home = $('#home-total');
    if (home) home.textContent = formatNumber(value);
    const quick = $('#quick-bank-total');
    if (quick) quick.textContent = formatNumber(value);
    const nav = $('#nav-bank-count');
    if (nav) nav.textContent = formatNumber(value);
  }

  let configCache = null;

  function getConfigData(force = false) {
    if (force || configCache === null) configCache = apiJson(`${API_PREFIX}/config`);
    return configCache;
  }

  function setText(id, value) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = value === null || value === undefined || value === '' ? '—' : String(value);
  }

  function setStatValue(id, value, unit) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = value === null || value === undefined || value === '' ? '—' : formatNumber(value);
    if (unit) {
      const small = document.createElement('small');
      small.textContent = unit;
      node.append(small);
    }
  }

  function relativeTime(value) {
    const time = Date.parse(value ?? '');
    if (!Number.isFinite(time)) return '—';
    const diff = Math.max(0, Date.now() - time);
    if (diff < 60 * 1000) return '刚刚';
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / (60 * 1000))} 分钟前`;
    if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / (60 * 60 * 1000))} 小时前`;
    if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / (24 * 60 * 60 * 1000))} 天前`;
    return new Date(time).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  }

  function updateSparkline(daily) {
    const values = Array.isArray(daily) ? daily.map((value) => Number(value) || 0).slice(-7) : [];
    const line = document.querySelector('.spark-line');
    const area = document.querySelector('.spark-area');
    const dot = document.querySelector('.spark-dot');
    if (!line || !area || !dot || values.length < 2) return;

    const width = 320;
    const height = 74;
    const top = 8;
    const bottom = 10;
    const max = Math.max(1, ...values);
    const step = width / (values.length - 1);
    const points = values.map((value, index) => {
      const x = index * step;
      const y = top + (1 - value / max) * (height - top - bottom);
      return [x, y];
    });
    const path = points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    line.setAttribute('d', path);
    area.setAttribute('d', `${path} L${width} ${height} L0 ${height} Z`);
    const [lastX, lastY] = points[points.length - 1];
    dot.setAttribute('cx', lastX.toFixed(1));
    dot.setAttribute('cy', lastY.toFixed(1));
  }

  function renderCoverage(points, facets) {
    const list = $('#coverage-list');
    const totalPoints = Array.isArray(points) ? points.length : 0;
    if (!list || totalPoints === 0) {
      if (list) list.innerHTML = '<p class="dash-loading">知识点库未找到</p>';
      $$('#stat-rings span').forEach((ring) => ring.style.setProperty('--p', '0%'));
      setText('coverage-total', '—');
      setStatValue('stat-coverage', null, '%');
      setText('stat-covered', '—');
      setText('stat-kp-total', '—');
      setText('stat-weak', '—');
      return;
    }

    const covered = new Set();
    const knowledge = Array.isArray(facets?.knowledge) ? facets.knowledge : [];
    for (const entry of knowledge) {
      const value = String(entry?.value ?? '');
      if (value.startsWith('points:')) covered.add(value.slice('points:'.length));
      else if (value !== '') covered.add(value);
    }

    const isCovered = (point) => covered.has(String(point.id)) || covered.has(`points:${point.id}`);
    let coveredCount = 0;
    const groups = new Map();
    for (const point of points) {
      const hit = isCovered(point);
      if (hit) coveredCount += 1;
      const moduleName = String((Array.isArray(point.path) && point.path[0]) || point.root || point.board || '其他')
        .replace(/模块$/, '');
      if (!groups.has(moduleName)) groups.set(moduleName, { total: 0, covered: 0 });
      const group = groups.get(moduleName);
      group.total += 1;
      if (hit) group.covered += 1;
    }

    const overall = Math.round((coveredCount / totalPoints) * 100);
    setStatValue('stat-coverage', overall, '%');
    setText('coverage-total', totalPoints);
    setText('stat-covered', coveredCount);
    setText('stat-kp-total', totalPoints);

    const rows = [...groups.entries()]
      .map(([name, group]) => ({
        name,
        total: group.total,
        covered: group.covered,
        percent: group.total === 0 ? 0 : Math.round((group.covered / group.total) * 100)
      }))
      .sort((left, right) => right.total - left.total)
      .slice(0, 5);

    const weak = [...groups.values()].filter((group) => group.total > 0 && group.covered / group.total < 0.6).length;
    setText('stat-weak', weak === 0 ? '全部覆盖' : `薄弱板块 ${weak}`);

    list.innerHTML = rows.length === 0
      ? '<p class="dash-loading">暂无板块数据</p>'
      : rows.map((row) => `
        <div class="coverage-row">
          <span>${escapeHtml(row.name)}</span>
          <div class="coverage-bar"><i style="--v:${row.percent}%"></i></div>
          <em>${row.percent}%</em>
        </div>`).join('');

    const rings = $$('#stat-rings span');
    rings.forEach((ring, index) => {
      const row = rows[index];
      ring.style.setProperty('--p', row ? `${row.percent}%` : '0%');
    });
  }

  function renderRecent(recent, today) {
    const list = $('#recent-list');
    if (!list) return;
    const items = Array.isArray(recent) ? recent : [];
    setText('recent-subtitle', today === null || today === undefined ? '今日新增 — 题 · 含历史' : `今日新增 ${today} 题 · 含历史`);
    if (items.length === 0) {
      list.innerHTML = '<li><span class="recent-id">—</span><span class="recent-title">还没有入库记录</span><span class="recent-time">—</span></li>';
      return;
    }
    list.innerHTML = items.slice(0, 5).map((item) => `
      <li>
        <span class="recent-id" title="${escapeHtml(item.id ?? '—')}">${escapeHtml(item.id ?? '—')}</span>
        <span class="recent-title" title="${escapeHtml(`${item.type || '题目'} · ${item.excerpt || item.source || ''}`)}">${escapeHtml(`${item.type || '题目'} · ${item.excerpt || item.source || ''}`.slice(0, 54))}</span>
        <span class="recent-time">${escapeHtml(relativeTime(item.updated || item.created))}</span>
      </li>`).join('');
  }

  async function refreshDashboard(options = {}) {
    const [config, items, knowledge, papers] = await Promise.all([
      getConfigData(options.force === true),
      apiJson(`${API_PREFIX}/items?page=1&pageSize=1`),
      apiJson(`${API_PREFIX}/knowledge-points`),
      fetchPapersStore()
    ]);

    if (config.ok === true) {
      const stats = config.stats ?? {};
      const total = Number.isFinite(Number(stats.bank)) ? Number(stats.bank) : (items.ok === true ? Number(items.total) : null);
      applyTotal(total);
      const builds = Number.isFinite(Number(stats.builds)) ? Number(stats.builds) : null;
      setStatValue('stat-builds', builds, '份');
      const recentBuilds = Array.isArray(stats.recentBuilds) ? stats.recentBuilds : [];
      setText('stat-build-detail', recentBuilds.length > 0 ? `最近：${recentBuilds[0]}` : (builds === null ? '需重启 DSH 加载统计' : '还没有导出工程'));
      const week = Number.isFinite(Number(stats.week)) ? Number(stats.week) : null;
      const today = Number.isFinite(Number(stats.today)) ? Number(stats.today) : null;
      setText('stat-week', week ?? '—');
      setText('stat-today', today ?? '—');
      setText('home-today', today ?? '—');
      setStatValue('stat-smart', today, '题 · 今日');
      const smartDetail = $('#stat-smart-detail');
      if (smartDetail) smartDetail.textContent = today === null || today === undefined
        ? '截图、图片、PDF、Word、TeX 统一从这里入库'
        : `今日已入库 ${today} 题 · 截图 / 图片 / PDF / Word / TeX 统一从这里入库`;
      dashboardStats = {};
      const trend = $('#stat-trend');
      if (trend) trend.innerHTML = week === null ? '+— <small>本周</small>' : `+${formatNumber(week)} <small>本周</small>`;
      const spark = document.querySelector('.stat-spark');
      if (Array.isArray(stats.daily)) {
        if (spark) spark.hidden = false;
        updateSparkline(stats.daily);
      } else if (spark) {
        spark.hidden = true;
      }
      renderRecent(Array.isArray(stats.recent) ? stats.recent : [], today);
    } else {
      setStatValue('stat-builds', null, '份');
      setStatValue('stat-smart', null, '题 · 今日');
      setText('stat-build-detail', '—');
      setText('stat-smart-detail', '入库统计暂不可用');
      dashboardStats = {};
      setText('stat-week', '—');
      setText('stat-today', '—');
      setText('home-today', '—');
      const trend = $('#stat-trend');
      if (trend) trend.innerHTML = '+— <small>本周</small>';
      const spark = document.querySelector('.stat-spark');
      if (spark) spark.hidden = true;
      renderRecent([], null);
      if (items.ok === true) applyTotal(items.total);
    }

    // 精品卷卡片：试卷数 / 含题数 / 最近更新（独立于 config，失败也不影响其它卡片）
    if (papers?.ok === true) {
      syncPapersStores(papers);
      const paperNodes = Array.isArray(papers.paperTree?.nodes) ? papers.paperTree.nodes : [];
      const paperList = paperNodes.filter((node) => node.type === 'paper');
      const paperCount = Number.isFinite(Number(papers.stats?.papers)) ? Number(papers.stats.papers) : paperList.length;
      setNavPapersCount(paperCount);
      setStatValue('stat-papers', paperCount, '卷');
      setText('stat-paper-questions', papers.stats?.questions ?? '—');
      const latest = [...paperList].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
      setText('stat-paper-detail', latest ? `最近：${latest.name}` : '还没有试卷');
    } else {
      setStatValue('stat-papers', null, '卷');
      setText('stat-paper-questions', '—');
      setText('stat-paper-detail', '—');
    }

    if (knowledge.ok === true && items.ok === true) {
      renderCoverage(knowledge.points, items.facets);
    } else {
      renderCoverage([], null);
    }
  }

  async function refreshEnvironment(options = {}) {
    const silent = options.silent === true;
    setChip('TeX 检测中');
    setPill('tex-env-pill', 'idle', '检测中');

    const data = await getConfigData(options.force === true);
    if (data.ok !== true) {
      environmentReady = false;
      setChip('宿主未就绪', 'bad');
      setPill('tex-env-pill', 'bad', '未连接');
      ['tex-xelatex', 'tex-gs', 'tex-template'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) node.textContent = '未连接';
      });
      const root = $('#data-root');
      if (root) root.textContent = '—';
      const preview = $('#editor-preview');
      if (preview) preview.disabled = true;
      if (!silent) showToast(data.message || '宿主未就绪');
      return false;
    }

    const toolchain = data.toolchain ?? {};
    const templates = data.templates ?? {};
    const missing = Array.isArray(toolchain.missing) ? toolchain.missing : [];
    const templateMissing = Array.isArray(templates.missing) ? templates.missing : [];
    const ready = toolchain.ok === true && templates.ok === true;
    environmentReady = ready;

    if (ready) setChip('TeX 就绪');
    else if (missing.length > 0) setChip(`缺少 ${missing.join(' / ')}`, 'bad');
    else if (templates.ok === false) setChip('模板缺失', 'bad');
    else setChip('TeX 未就绪', 'warn');

    setPill(
      'tex-env-pill',
      ready ? 'ok' : (missing.length > 0 || templateMissing.length > 0 ? 'bad' : 'warn'),
      ready ? '就绪' : '需处理'
    );

    const xelatex = $('#tex-xelatex');
    if (xelatex) {
      xelatex.textContent = toolchain.xelatex ? `已找到 · ${shortPath(toolchain.xelatex)}` : '未找到';
      xelatex.title = toolchain.xelatex || '未找到 xelatex';
    }

    const gs = $('#tex-gs');
    if (gs) {
      gs.textContent = toolchain.gs ? `已找到 · ${shortPath(toolchain.gs)}` : '未找到';
      gs.title = toolchain.gs || '未找到 Ghostscript';
    }

    const template = $('#tex-template');
    if (template) {
      template.textContent = templates.ok === true
        ? `模板齐备${templates.dir ? ` · ${shortPath(templates.dir)}` : ''}`
        : `缺少：${templateMissing.join('、') || '模板文件'}`;
      template.title = templates.dir || templateMissing.join('、');
    }

    const root = $('#data-root');
    if (root) {
      const resolved = data.resolvedRoot || data.config?.bankRoot || '';
      root.textContent = resolved || '—';
      root.title = resolved;
    }

    const builds = $('#data-builds');
    if (builds) {
      const count = data.stats?.builds;
      builds.textContent = Number.isFinite(Number(count)) ? `${count} 个` : '—';
    }

    const indexed = $('#data-index');
    if (indexed) indexed.textContent = data.stats?.indexedAt ?? '—';

    if (Number.isFinite(Number(data.stats?.bank))) applyTotal(data.stats.bank);

    const preview = $('#editor-preview');
    if (preview) preview.disabled = !ready;

    if (!silent) {
      showToast(ready
        ? 'TeX 环境检测通过'
        : `TeX 环境不完整：${[...missing, ...templateMissing].join('、') || '请查看设置页'}`);
    }
    return ready;
  }

  function ollamaEndpoint() {
    const input = $('#ollama-endpoint');
    const value = input?.value.trim() || DEFAULT_OLLAMA;
    if (input && value !== input.value) input.value = value;
    return value;
  }

  function matchModel(models, wanted) {
    const names = (models ?? []).map((model) => model.name).filter(Boolean);
    if (names.includes(wanted)) return wanted;
    const base = wanted.split(':')[0];
    return names.find((name) => name === `${base}:latest` || name.startsWith(`${base}:`)) ?? null;
  }

  function modelState(installed, loaded, running) {
    if (!running) return { kind: 'idle', text: '服务未启动' };
    if (!installed) return { kind: 'bad', text: '未安装' };
    if (loaded) return { kind: 'ok', text: '已加载' };
    return { kind: 'idle', text: '可用 · 未加载' };
  }

  function setDotState(id, installed, loaded, running) {
    const dot = document.getElementById(id);
    if (!dot) return;
    const tone = !running || !installed ? 'dot--coral' : (loaded ? 'dot--mint' : 'dot--gold');
    dot.className = `dot ${tone}`;
  }

  function applyOllamaState(result) {
    const running = result.ok === true && result.running === true;
    const models = Array.isArray(result.models) ? result.models : [];
    const loadedNames = new Set((Array.isArray(result.loaded) ? result.loaded : []).map((model) => model.name));

    const ocrName = matchModel(models, MODEL_OCR);
    const cleanName = matchModel(models, MODEL_CLEAN);

    if (running) {
      setPill('ollama-service-pill', 'ok', `运行中${result.version ? ` · v${result.version}` : ''}`);
    } else if (result.ok === false) {
      setPill('ollama-service-pill', 'bad', '未连接');
    } else {
      setPill('ollama-service-pill', 'bad', '未运行');
    }

    const ocrState = modelState(Boolean(ocrName), loadedNames.has(ocrName), running);
    const cleanState = modelState(Boolean(cleanName), loadedNames.has(cleanName), running);
    setPill('model-ocr-status', ocrState.kind, ocrState.text);
    setPill('model-clean-status', cleanState.kind, cleanState.text);

    const ocrNode = $('#model-ocr-name');
    if (ocrNode) ocrNode.textContent = MODEL_OCR;
    const cleanNode = $('#model-clean-name');
    if (cleanNode) cleanNode.textContent = MODEL_CLEAN;

    const ocrLabel = ocrName ? modelState(true, loadedNames.has(ocrName), running).text : modelState(Boolean(ocrName), false, running).text;
    const cleanLabel = cleanName ? modelState(true, loadedNames.has(cleanName), running).text : modelState(Boolean(cleanName), false, running).text;

    const manualName = $('#manual-ocr-model');
    if (manualName) manualName.textContent = MODEL_OCR;
    const manualStatus = $('#manual-ocr-status');
    if (manualStatus) manualStatus.textContent = `OCR · ${running ? ocrLabel : '未连接'}`;
    setDotState('manual-ocr-dot', Boolean(ocrName), loadedNames.has(ocrName), running);

    const texName = $('#tex-clean-model');
    if (texName) texName.textContent = MODEL_CLEAN;
    const texStatus = $('#tex-clean-status');
    if (texStatus) texStatus.textContent = `清洗与单位整理 · ${running ? cleanLabel : '未连接'}`;
    setDotState('tex-clean-dot', Boolean(cleanName), loadedNames.has(cleanName), running);

    const quick = $('#quick-ocr-status');
    if (quick) {
      const tone = !running || !ocrName ? 'dot--coral' : (loadedNames.has(ocrName) ? 'dot--mint' : 'dot--gold');
      quick.innerHTML = `<i class="dot ${tone}"></i>识别模型 · ${running ? ocrLabel : '未连接'}`;
    }

    setTopbarModel(MODEL_OCR.replace(/:latest$/, ''));
    const topbarDot = $('#topbar-model-dot');
    if (topbarDot) {
      topbarDot.style.background = running ? 'var(--accent)' : 'var(--coral)';
      topbarDot.style.boxShadow = running ? '0 0 8px color-mix(in srgb, var(--accent) 70%, transparent)' : 'none';
    }

    const start = $('#ollama-start');
    if (start) start.disabled = running;
    const stop = $('#ollama-stop');
    if (stop) stop.disabled = !running;
  }

  async function refreshOllama(options = {}) {
    const endpoint = options.endpoint ?? ollamaEndpoint();
    const result = await apiV2(`${API_V2}/ollama/status?endpoint=${encodeURIComponent(endpoint)}`);
    applyOllamaState(result);
    if (options.silent !== true) {
      if (result.ok === true && result.running === true) {
        showToast(`Ollama 连接正常 · ${(result.models ?? []).length} 个模型`);
      } else {
        showToast(result.message || 'Ollama 未运行，可点击启动服务');
      }
    }
    return result;
  }

  async function controlOllama(action) {
    const button = action === 'start' ? $('#ollama-start') : $('#ollama-stop');
    const restore = setLoading(button, action === 'start' ? '启动中…' : '停止中…');
    const endpoint = ollamaEndpoint();
    const result = await apiV2(`${API_V2}/ollama/${action}?endpoint=${encodeURIComponent(endpoint)}`, { method: 'POST' });
    restore();
    await refreshOllama({ silent: true, endpoint });
    if (result.ok === true) {
      showToast(action === 'start' ? 'Ollama 已启动' : 'Ollama 已停止');
    } else {
      showToast(result.message || (action === 'start' ? 'Ollama 启动失败' : 'Ollama 停止失败'));
    }
    return result;
  }

  async function testOllama() {
    const button = $('#ollama-test');
    const restore = setLoading(button, '连接中…');
    const result = await refreshOllama({ silent: true });
    restore();
    if (result.ok === true && result.running === true) {
      showToast(`Ollama 连接正常 · ${(result.models ?? []).length} 个模型`);
    } else {
      showToast(result.message || 'Ollama 未运行，可点击启动服务');
    }
  }


  /* ------------------------------------------------------------------ */
  /* 外部模型                                                           */
  /* ------------------------------------------------------------------ */

  let externalProviders = [];

  function externalRoleLabel(role) {
    if (role === 'ocr') return '识图';
    if (role === 'both') return '识图 + 清洗';
    return '清洗';
  }

  function renderExternalProviders(errorMessage = '') {
    const list = $('#external-list');
    const pill = $('#external-count-pill');
    if (!list) return;

    if (errorMessage !== '') {
      setPill('external-count-pill', 'bad', '未连接');
      list.innerHTML = `
        <div class="external-empty">
          <span>${ICON('cpu')}</span>
          <strong>外部模型宿主未就绪</strong>
          <p>${escapeHtml(errorMessage)}</p>
        </div>`;
      return;
    }

    if (pill) setPill('external-count-pill', externalProviders.length === 0 ? 'idle' : 'ok', `${externalProviders.length} 个`);
    if (externalProviders.length === 0) {
      list.innerHTML = `
        <div class="external-empty">
          <span>${ICON('cpu')}</span>
          <strong>还没有外部模型</strong>
          <p>添加一个 OpenAI 兼容端点后，就能在采集或清洗时选择它。</p>
        </div>`;
      return;
    }

    list.innerHTML = externalProviders.map((provider) => `
      <article class="external-row${provider.enabled ? '' : ' is-disabled'}">
        <div class="external-main">
          <div class="external-title">
            <strong>${escapeHtml(provider.name || provider.model)}</strong>
            <span class="tag tag--source">${escapeHtml(externalRoleLabel(provider.role))}</span>
            <span class="status-pill status-pill--${provider.enabled ? 'ok' : 'idle'}"><i></i>${provider.enabled ? '启用' : '停用'}</span>
          </div>
          <div class="external-meta">
            <span title="${escapeHtml(provider.baseUrl)}">${escapeHtml(provider.baseUrl)}</span>
            <span title="${escapeHtml(provider.model)}">${escapeHtml(provider.model)}</span>
            <span>${provider.hasKey ? `Key ${escapeHtml(provider.keyHint || '已保存')}` : '无 Key'}</span>
          </div>
        </div>
        <div class="external-actions">
          <button class="icon-btn" type="button" data-external-action="test" data-id="${escapeHtml(provider.id)}" title="测试连接" aria-label="测试连接">${ICON('refresh')}</button>
          <button class="icon-btn" type="button" data-external-action="edit" data-id="${escapeHtml(provider.id)}" title="编辑" aria-label="编辑">${ICON('pen')}</button>
          <button class="icon-btn" type="button" data-external-action="delete" data-id="${escapeHtml(provider.id)}" title="删除" aria-label="删除">${ICON('trash')}</button>
        </div>
      </article>`).join('');
  }

  async function loadExternalProviders(options = {}) {
    const result = await apiV2(`${API_V2}/external`);
    if (result.ok === true && Array.isArray(result.providers)) {
      // F3-3：空列表也视为有效结果（用户可能删光了模型）；但仍保留下拉框已选值，交由 populate 处理。
      externalProviders = result.providers;
      renderExternalProviders();
      return result;
    }
    // F3-3：接口失败/异常时不清空已加载的模型，避免异步重载把一键入库面板的已选模型冲掉。
    // 仅在显式（非 silent）调用时才回退为空并提示。
    if (options.silent !== true) {
      externalProviders = [];
      renderExternalProviders(result.message || '宿主还没有外部模型接口，重启 DSH 后再试');
      showToast(result.message || '外部模型读取失败');
    }
    return result;
  }

  function openExternalForm(provider = null) {
    const form = $('#external-form');
    if (!form) return;
    form.hidden = false;
    $('#external-id').value = provider?.id ?? '';
    $('#external-name').value = provider?.name ?? '';
    $('#external-base').value = provider?.baseUrl ?? '';
    $('#external-model').value = provider?.model ?? '';
    $('#external-key').value = '';
    $('#external-key').placeholder = provider?.hasKey ? '已保存 · 留空沿用' : 'sk-…';
    $('#external-role').value = provider?.role ?? 'clean';
    $('#external-enabled').checked = provider?.enabled !== false;
    const result = $('#external-test-result');
    if (result) {
      result.textContent = '';
      result.className = 'external-test-result';
    }
    form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    window.setTimeout(() => $('#external-name')?.focus(), 80);
  }

  function closeExternalForm() {
    const form = $('#external-form');
    if (form) form.hidden = true;
  }

  function externalFormValue() {
    return {
      id: $('#external-id')?.value ?? '',
      name: $('#external-name')?.value.trim() ?? '',
      baseUrl: $('#external-base')?.value.trim() ?? '',
      model: $('#external-model')?.value.trim() ?? '',
      apiKey: $('#external-key')?.value ?? '',
      role: $('#external-role')?.value ?? 'clean',
      enabled: $('#external-enabled')?.checked !== false
    };
  }

  function setExternalTestResult(text, kind = '') {
    const node = $('#external-test-result');
    if (!node) return;
    node.textContent = text;
    node.className = `external-test-result${kind === '' ? '' : ` is-${kind}`}`;
  }

  async function saveExternalProvider(event) {
    event.preventDefault();
    const value = externalFormValue();
    if (value.baseUrl === '') {
      showToast('请填写 Base URL');
      return;
    }
    if (value.model === '') {
      showToast('请填写模型名');
      return;
    }
    const button = $('#external-save');
    const restore = setLoading(button, '保存中…');
    const body = {
      id: value.id === '' ? undefined : value.id,
      name: value.name,
      baseUrl: value.baseUrl,
      model: value.model,
      role: value.role,
      enabled: value.enabled
    };
    if (value.apiKey.trim() !== '') body.apiKey = value.apiKey.trim();
    const result = await apiV2(`${API_V2}/external/save`, { method: 'POST', body });
    restore();
    if (result.ok === true) {
      showToast('外部模型已保存');
      closeExternalForm();
      await loadExternalProviders({ silent: true });
    } else {
      showToast(result.message || '保存失败');
    }
  }

  async function testExternalForm() {
    const value = externalFormValue();
    if (value.baseUrl === '') {
      showToast('请填写 Base URL');
      return;
    }
    if (value.model === '' && value.id === '') {
      showToast('请填写模型名');
      return;
    }
    const button = $('#external-test');
    const restore = setLoading(button, '测试中…');
    const body = {
      id: value.id === '' ? undefined : value.id,
      baseUrl: value.baseUrl,
      model: value.model
    };
    if (value.apiKey.trim() !== '') body.apiKey = value.apiKey.trim();
    const result = await apiV2(`${API_V2}/external/test`, { method: 'POST', body });
    restore();
    if (result.ok === true) {
      const detail = result.mode === 'models'
        ? `连接成功 · ${(result.models ?? []).length} 个模型`
        : '连接成功 · 聊天接口可达';
      const warning = result.modelFound === false ? '（模型名不在返回列表中，请核对）' : '';
      setExternalTestResult(`${detail}${warning}`, warning === '' ? 'ok' : 'warn');
    } else {
      setExternalTestResult(result.message || '连接失败', 'bad');
    }
  }

  async function testExternalSaved(provider, button) {
    const restore = setLoading(button, '');
    const result = await apiV2(`${API_V2}/external/test`, { method: 'POST', body: { id: provider.id } });
    restore();
    if (result.ok === true) {
      showToast(result.mode === 'models'
        ? `连接正常 · ${(result.models ?? []).length} 个模型`
        : '连接正常 · 聊天接口可达');
    } else {
      showToast(result.message || '连接失败');
    }
  }

  async function deleteExternalProvider(provider) {
    if (!window.confirm(`删除外部模型「${provider.name || provider.model}」？`)) return;
    const result = await apiV2(`${API_V2}/external/delete`, { method: 'POST', body: { id: provider.id } });
    if (result.ok === true) {
      showToast('外部模型已删除');
      await loadExternalProviders({ silent: true });
    } else {
      showToast(result.message || '删除失败');
    }
  }


  /* ------------------------------------------------------------------ */
  /* 命令面板                                                           */
  /* ------------------------------------------------------------------ */

  let paletteActive = 0;

  function visiblePaletteItems() {
    return $$('#palette-list .palette-item, #palette-results .palette-result')
      .filter((item) => !item.classList.contains('is-hidden'));
  }

  function setPaletteActive(index) {
    const items = visiblePaletteItems();
    if (!items.length) return;
    paletteActive = (index + items.length) % items.length;
    $$('#palette-list .palette-item, #palette-results .palette-result').forEach((item) => item.classList.remove('is-active'));
    items[paletteActive].classList.add('is-active');
  }

  let paletteSearchTimer = 0;
  let paletteSearchSeq = 0;

  function paletteResultButton(title, subtitle, kind, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'palette-result';
    button.innerHTML = `<span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(subtitle)}</small></span><span class="palette-result-kind">${escapeHtml(kind)}</span>`;
    button.addEventListener('click', () => { closePalette(); action(); });
    button.addEventListener('mouseenter', () => { const items = visiblePaletteItems(); setPaletteActive(items.indexOf(button)); });
    return button;
  }

  function renderPaletteResults(tasks, questions, term) {
    const holder = $('#palette-results');
    const head = $('#palette-dynamic-head');
    if (!holder) return;
    holder.replaceChildren();
    const has = tasks.length > 0 || questions.length > 0;
    if (head) { head.hidden = !has; head.textContent = `搜索 “${term}”`; }
    if (!has) return;
    for (const job of tasks.slice(0, 6)) {
      holder.appendChild(paletteResultButton(job.title || job.id, `${job.toolId || '任务'} · ${job.status || ''}`, '任务', () => {
        if (jobIsPdf(job)) { openPdf2Img(); return; }
        if (job.toolId === 'docx-images') { void openDocxFromJob(job.id); return; }
        if (job.toolId === 'ocr') { void openOcrFromJob(job.id); return; }
        void openJobDetail(job);
      }));
    }
    for (const item of questions.slice(0, 6)) {
      holder.appendChild(paletteResultButton(item.title || item.id || '题目', item.excerpt || item.id || '', '题目', () => {
        navigate('bank');
        state.filters.search = term;
        const input = $('#bank-search'); if (input) input.value = term;
        void loadBank();
      }));
    }
  }

  async function searchPalette(term) {
    const query = term.trim();
    if (query === '') { renderPaletteResults([], [], ''); return; }
    const seq = ++paletteSearchSeq;
    try {
      const [jobsResult, questionsResult, pdfResult] = await Promise.allSettled([
        apiJson(`${API_V2}/jobs`),
        apiJson(`${API_PREFIX}/items?q=${encodeURIComponent(query)}&pageSize=8`),
        fetch('/pdf2img/tasks').then((response) => response.ok ? response.json() : { tasks: [] })
      ]);
      if (seq !== paletteSearchSeq) return;
      const needle = query.toLowerCase();
      let tasks = [];
      if (jobsResult.status === 'fulfilled' && jobsResult.value.ok === true) tasks = jobsResult.value.jobs ?? [];
      if (pdfResult.status === 'fulfilled') {
        for (const task of pdfResult.value.tasks ?? []) tasks.push({ id: `pdf-${task.id}`, pdf: true, title: task.label || 'PDF 导出', toolId: 'PDF', status: task.status });
      }
      tasks = tasks.filter((job) => `${job.title ?? ''} ${job.id ?? ''} ${job.toolId ?? ''}`.toLowerCase().includes(needle));
      const questions = questionsResult.status === 'fulfilled' && questionsResult.value.ok === true ? (questionsResult.value.items ?? []) : [];
      renderPaletteResults(tasks, questions, query);
      setPaletteActive(0);
    } catch { /* 搜索失败保持静态结果 */ }
  }

  function filterPalette(term) {
    const needle = term.trim().toLowerCase();
    $$('#palette-list .palette-item').forEach((item) => {
      const haystack = item.textContent.toLowerCase();
      item.classList.toggle('is-hidden', needle !== '' && !haystack.includes(needle));
    });
    paletteActive = 0;
    setPaletteActive(0);
    window.clearTimeout(paletteSearchTimer);
    paletteSearchTimer = window.setTimeout(() => { void searchPalette(term); }, 220);
  }


  function openPalette() {
    const scrim = $('#palette-scrim');
    const input = $('#palette-search');
    if (!scrim || !input) return;
    state.paletteOpen = true;
    scrim.hidden = false;
    input.value = '';
    filterPalette('');
    window.setTimeout(() => input.focus(), 30);
  }

  function closePalette() {
    const scrim = $('#palette-scrim');
    if (!scrim) return;
    state.paletteOpen = false;
    scrim.hidden = true;
  }

  function executeCommand(command) {
    closePalette();

    if (command === 'tool-docx') { openQuickTool('docx'); return; }
    if (command === 'tool-columns') { openQuickTool('columns'); return; }
    if (command === 'tool-format') { openQuickTool('format'); return; }
    if (command === 'tool-pdf') { openPdf2Img(); return; }
    if (command === 'tool-ocr') { openQuickTool('ocr'); return; }
    if (command === 'tool-image') { openQuickTool('image'); return; }
    if (command === 'tool-jobs') { openJobs(); return; }
    if (command === 'tool-storage') { openStorage(); return; }

    if (command === 'smart') { navigate('manage', { manageTab: 'smart', smartTab: 'crop' }); return; }
    if (command === 'edit') { openBankEditModal([...state.cart]); return; }
    if (command === 'new-smart') { navigate('manage', { manageTab: 'smart', smartTab: 'crop' }); return; }
    if (command === 'new-tex') { navigate('manage', { manageTab: 'smart', smartTab: 'tex' }); return; }

    if (command === 'export') {
      navigate('bank');
      window.setTimeout(() => openDrawer('export'), 120);
      return;
    }

    if (SPACES[command]) navigate(command);
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                           */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    document.addEventListener('click', (event) => {
      const sceneButton = event.target.closest('[data-scene-set]');
      if (sceneButton) {
        applyScene(sceneButton.dataset.sceneSet, true);
        return;
      }

      const goto = event.target.closest('[data-goto]');
      if (goto) {
        event.preventDefault();
        navigate(goto.dataset.goto, {
          manageTab: goto.dataset.manageTab,
          smartTab: goto.dataset.smartTab,
          // 首页/面板里的「精品卷」入口始终回列表，不被残留的详情深链拽回详情。
          ...(goto.dataset.goto === 'papers' ? { paperId: '', folderId: '' } : {})
        });
        return;
      }

      const space = event.target.closest('[data-space]');
      if (space) {
        // 点侧栏「精品卷」回列表；深链进详情只走 hash / 卷卡片，避免点了导航还停在详情。
        navigate(space.dataset.space, space.dataset.space === 'papers' ? { paperId: '', folderId: '' } : {});
      }
    });

    // 主题色按钮：点击后同步设置页的选中态。
    $$('[data-scene-set]').forEach((button) => {
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        applyScene(button.dataset.sceneSet, true);
      });
    });

    // 题库：题型、搜索、分面筛选、分页
    $('#bank-refresh')?.addEventListener('click', () => { void loadBank(); showToast('题库已刷新'); });
    bindBankFilterDrops();
    $('#bank-type')?.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-type]');
      if (!button) return;
      state.filters.type = button.dataset.type || 'all';
      state.bank.page = 1;
      loadBank();
    });

    const search = $('#bank-search');
    let searchTimer = 0;
    if (search) {
      search.addEventListener('input', () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          state.filters.search = search.value;
          state.bank.page = 1;
          loadBank();
        }, 320);
      });
      search.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        window.clearTimeout(searchTimer);
        state.filters.search = search.value;
        state.bank.page = 1;
        void loadBank().then(() => scrollListToTop('#bank-list'));
      });
    }

    const setBankFilterOpen = (open) => {
      const aside = $('#bank-filters');
      const scrim = $('#bank-filter-scrim');
      const toggle = $('#bank-filter-toggle');
      if (!aside) return;
      aside.classList.toggle('is-open', open);
      if (scrim) scrim.hidden = !open;
      if (toggle) toggle.setAttribute('aria-expanded', String(open));
    };
    $('#bank-filter-toggle')?.addEventListener('click', () => setBankFilterOpen(true));
    $('#bank-filter-close')?.addEventListener('click', () => setBankFilterOpen(false));
    $('#bank-filter-scrim')?.addEventListener('click', () => setBankFilterOpen(false));

    $('#bank-filter-menus')?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      const set = state.filters[input.name];
      if (!set) return;
      if (input.checked) set.add(input.value);
      else set.delete(input.value);
      if (input.name === 'track') {
        const tracks = [...state.filters.track];
        const allowed = tracks.length > 0
          ? [...new Set(tracks.flatMap((track) => INTAKE_STAGES[track] ?? []))]
          : null;
        if (allowed) for (const stage of [...state.filters.stage]) if (!allowed.includes(stage)) state.filters.stage.delete(stage);
      }
      state.bank.page = 1;
      loadBank();
    });

    /* ---------- 精品卷页事件（书架/列表 + 详情，统一委托） ---------- */
    $('#pg-search')?.addEventListener('input', (event) => {
      state.paperGallery.search = event.target.value;
      state.paperGallery.page = 1;
      renderPaperGallery();
    });
    $('#pg-sort')?.addEventListener('change', (event) => {
      state.paperGallery.sort = event.target.value;
      state.paperGallery.page = 1;
      renderPaperGallery();
    });
    const pgJumpTo = (input) => {
      const page = Number(input?.value);
      if (!Number.isFinite(page) || page < 1) { showToast('请输入有效页码'); return; }
      state.paperGallery.page = Math.floor(page);
      if (input) input.value = '';
      renderPaperGallery();
      scrollListToTop('#pg-list');
    };
    const pgPageList = $('#pg-page-list');
    pgPageList?.addEventListener('click', (event) => {
      const viewButton = event.target.closest('[data-pg-view]');
      if (viewButton) { setPaperView(viewButton.dataset.pgView); return; }
      const pageButton = event.target.closest('[data-pager-btns] button[data-page]');
      if (pageButton) {
        if (pageButton.disabled) return;
        state.paperGallery.page = Number(pageButton.dataset.page) || 1;
        renderPaperGallery();
        scrollListToTop('#pg-list');
        return;
      }
      const goButton = event.target.closest('[data-pager-go]');
      if (goButton) { pgJumpTo(goButton.closest('.pg-pager')?.querySelector('[data-pager-jump]')); }
    });
    pgPageList?.addEventListener('change', (event) => {
      const size = event.target.closest('[data-pager-size]');
      if (!size) return;
      state.paperGallery.pageSize = Math.max(1, Math.min(100, Number(size.value) || 18));
      state.paperGallery.page = 1;
      renderPaperGallery();
      scrollListToTop('#pg-list');
    });
    pgPageList?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      const input = event.target.closest?.('[data-pager-jump]');
      if (!input) return;
      event.preventDefault();
      pgJumpTo(input);
    });
    $('#pg-tree')?.addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-pg-toggle]');
      if (!toggle) return;
      event.stopPropagation();
      const key = toggle.dataset.pgToggle;
      if (state.filterTreeExpanded.has(key)) state.filterTreeExpanded.delete(key); else state.filterTreeExpanded.add(key);
      renderPaperTree();
    });
    document.addEventListener('click', (event) => {
      if (state.space !== 'papers') return;
      const menuToggle = event.target.closest('[data-pg-menu-toggle]');
      if (menuToggle) {
        event.preventDefault();
        const menu = menuToggle.closest('.pg-da-menu');
        const panel = menu?.querySelector('[data-pg-menu-panel]');
        const willOpen = Boolean(panel && panel.hidden);
        closeDetailMenus();
        if (panel && willOpen) {
          panel.hidden = false;
          menuToggle.setAttribute('aria-expanded', 'true');
          // 绝对定位在菜单容器内，但左右/上下按视口夹取：窄屏贴边时菜单不会溢出屏幕
          const menuBox = menuToggle.closest('.pg-da-menu');
          const toggleRect = menuToggle.getBoundingClientRect();
          const parentRect = (menuBox ?? menuToggle).getBoundingClientRect();
          const panelWidth = panel.offsetWidth;
          const panelHeight = panel.offsetHeight;
          const alignRight = Boolean(menuToggle.closest('.pg-da-menu--right'));
          const preferredLeft = alignRight ? toggleRect.right - panelWidth : toggleRect.left;
          const left = Math.min(Math.max(8, preferredLeft), Math.max(8, window.innerWidth - panelWidth - 8));
          let top = toggleRect.bottom + 4;
          if (top + panelHeight > window.innerHeight - 8) top = Math.max(8, toggleRect.top - panelHeight - 4);
          panel.style.position = 'absolute';
          panel.style.left = `${Math.round(left - parentRect.left)}px`;
          panel.style.top = `${Math.round(top - parentRect.top)}px`;
          panel.style.right = 'auto';
        }
        return;
      }
      if (!event.target.closest('.pg-da-menu')) closeDetailMenus();
      const folder = event.target.closest('[data-pg-folder]');
      if (folder && !event.target.closest('[data-pg-toggle]') && !event.target.closest('[data-pg-action]')) {
        event.preventDefault();
        openPaperFolder(folder.dataset.pgFolder ?? '');
        return;
      }
      const itemButton = event.target.closest('[data-pg-item-action]');
      if (itemButton && !itemButton.disabled) {
        event.preventDefault();
        event.stopPropagation();
        void pgApplyItemAction(itemButton.dataset.pgItemAction, itemButton.dataset.pgItemId);
        return;
      }
      const button = event.target.closest('[data-pg-action]');
      if (!button || button.disabled) return;
      const action = button.dataset.pgAction;
      closeDetailMenus();
      if (action === 'back') { closePaperDetail(); return; }
      if (action === 'open') {
        event.preventDefault();
        void openPaperDetail(button.dataset.pgId);
        return;
      }
      void pgHandleAction(action, button.dataset.pgId ?? '');
    });
    document.addEventListener('keydown', (event) => {
      if (state.space !== 'papers') return;
      if (event.key === 'Escape') {
        closeDetailMenus();
        clearDetailPreviewTimer();
        hideTrayPreview();
        // 抽屉详情：无弹窗/菜单/选题抽屉占用 Esc 时收起
        if (state.paperGallery.detail && !pgPicker.open
          && !document.querySelector('.pg-modal-overlay, .paper-move-overlay, dialog.ask-modal[open]')) {
          event.preventDefault();
          closePaperDetail();
        }
        return;
      }
      if (event.key !== 'Enter') return;
      const folder = event.target.closest?.('[data-pg-folder][role="button"]');
      if (folder) { event.preventDefault(); openPaperFolder(folder.dataset.pgFolder ?? ''); return; }
      const card = event.target.closest?.('[data-pg-action="open"][role="button"]');
      if (!card) return;
      event.preventDefault();
      void openPaperDetail(card.dataset.pgId);
    });
    document.addEventListener('change', (event) => {
      if (!event.target?.matches?.('[data-pg-detail-answers]')) return;
      const detail = state.paperGallery.detail;
      if (!detail) return;
      detail.showAnswers = event.target.checked;
      detail.answerOverrides.clear();
      // 双态驻留：只切每张卡的 hidden，不重建详情列表
      applyPaperDetailAnswerVisibility();
    });

    // 书架文件夹拖拽排序：同级文件夹顺序保存到节点 order。
    const pgShelfFoldersEl = $('#pg-shelf-folders');
    if (pgShelfFoldersEl) {
      let pgDragId = '';
      const clearPgDrag = () => {
        pgShelfFoldersEl.querySelectorAll('.is-dragging,.is-drop-target').forEach((el) => el.classList.remove('is-dragging', 'is-drop-target'));
      };
      pgShelfFoldersEl.addEventListener('dragstart', (event) => {
        const card = event.target.closest?.('.pg-book[draggable="true"]');
        if (!card) return;
        pgDragId = card.dataset.pgBook || '';
        if (!pgDragId) { event.preventDefault(); return; }
        card.classList.add('is-dragging');
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', pgDragId);
        } catch { /* ignore */ }
      });
      pgShelfFoldersEl.addEventListener('dragover', (event) => {
        if (!pgDragId) return;
        const card = event.target.closest?.('.pg-book[draggable="true"]');
        if (!card) return;
        event.preventDefault();
        try { event.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
        pgShelfFoldersEl.querySelectorAll('.pg-book.is-drop-target').forEach((el) => { if (el !== card) el.classList.remove('is-drop-target'); });
        if ((card.dataset.pgBook || '') !== pgDragId) card.classList.add('is-drop-target');
      });
      pgShelfFoldersEl.addEventListener('dragend', () => { pgDragId = ''; clearPgDrag(); });
      pgShelfFoldersEl.addEventListener('drop', async (event) => {
        const targetCard = event.target.closest?.('.pg-book[draggable="true"]');
        const dragId = pgDragId || event.dataTransfer?.getData('text/plain') || '';
        if (!targetCard || !dragId) { pgDragId = ''; clearPgDrag(); return; }
        const targetId = targetCard.dataset.pgBook || '';
        const cards = [...pgShelfFoldersEl.querySelectorAll('.pg-book')];
        const siblings = cards.map((el) => el.dataset.pgBook || '').filter(Boolean);
        if (!siblings.includes(dragId) || !siblings.includes(targetId) || dragId === targetId) {
          pgDragId = ''; clearPgDrag(); return;
        }
        event.preventDefault();
        const rect = targetCard.getBoundingClientRect();
        const horizontalCloser = Math.abs(event.clientX - (rect.left + rect.width / 2)) > Math.abs(event.clientY - (rect.top + rect.height / 2));
        const pointerAfter = horizontalCloser ? event.clientX > rect.left + rect.width / 2 : event.clientY > rect.top + rect.height / 2;
        const remaining = siblings.filter((id) => id !== dragId);
        let targetIndex = remaining.indexOf(targetId);
        if (targetIndex < 0) { pgDragId = ''; clearPgDrag(); return; }
        const insertIndex = pointerAfter ? targetIndex + 1 : targetIndex;
        const nextIds = [...remaining];
        nextIds.splice(insertIndex, 0, dragId);
        if (nextIds.join('\n') === siblings.join('\n')) { pgDragId = ''; clearPgDrag(); return; }
        const orderMap = new Map(nextIds.map((id, index) => [id, index]));
        for (const node of state.paperGallery.nodes ?? []) {
          if (orderMap.has(node.id)) node.order = orderMap.get(node.id);
        }
        pgDragId = '';
        clearPgDrag();
        renderPaperGallery();
        try {
          const result = await apiJson(`${API_V2}/papers/reorder`, {
            method: 'POST',
            body: { items: nextIds.map((id, index) => ({ id, order: index })) }
          });
          if (result.ok !== true) throw new Error(result.error || '排序保存失败');
          showToast('章节顺序已保存');
        } catch (error) {
          showToast(`排序保存失败：${error.message}`);
          await loadPaperGallery();
        }
      });
    }

    // 书架试卷区拖拽排序：同一层试卷书封之间调整顺序，保存到节点 order（拖拽后切回「推荐优先」，只渲染当前层）。
    const pgListEl = $('#pg-list');
    if (pgListEl) {
      let pgPaperDragId = '';
      const clearPgPaperDrag = () => {
        pgListEl.querySelectorAll('.is-dragging,.is-drop-target').forEach((el) => el.classList.remove('is-dragging', 'is-drop-target'));
      };
      const resetPgPaperDrag = () => {
        pgPaperDragId = '';
        clearPgPaperDrag();
      };
      pgListEl.addEventListener('dragstart', (event) => {
        const card = event.target.closest?.('.pg-book--paper[draggable="true"]');
        if (!card) return;
        pgPaperDragId = card.dataset.pgCard || '';
        if (!pgPaperDragId) { event.preventDefault(); resetPgPaperDrag(); return; }
        card.classList.add('is-dragging');
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', pgPaperDragId);
        } catch { /* ignore */ }
      });
      pgListEl.addEventListener('dragover', (event) => {
        if (!pgPaperDragId) return;
        const card = event.target.closest?.('.pg-book--paper[draggable="true"]');
        if (!card) return;
        event.preventDefault();
        try { event.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
        pgListEl.querySelectorAll('.pg-book--paper.is-drop-target').forEach((el) => { if (el !== card) el.classList.remove('is-drop-target'); });
        if ((card.dataset.pgCard || '') !== pgPaperDragId) card.classList.add('is-drop-target');
      });
      pgListEl.addEventListener('dragend', resetPgPaperDrag);
      pgListEl.addEventListener('drop', async (event) => {
        const targetCard = event.target.closest?.('.pg-book--paper[draggable="true"]');
        const dragId = pgPaperDragId || event.dataTransfer?.getData('text/plain') || '';
        if (!targetCard || !dragId) { resetPgPaperDrag(); return; }
        const targetId = targetCard.dataset.pgCard || '';
        const cards = [...pgListEl.querySelectorAll('.pg-book--paper[draggable="true"]')];
        const siblings = cards.map((el) => el.dataset.pgCard || '').filter(Boolean);
        if (!siblings.includes(dragId) || !siblings.includes(targetId) || dragId === targetId) {
          resetPgPaperDrag(); return;
        }
        event.preventDefault();
        const rect = targetCard.getBoundingClientRect();
        const pointerAfter = event.clientX > rect.left + rect.width / 2;
        const remaining = siblings.filter((id) => id !== dragId);
        let targetIndex = remaining.indexOf(targetId);
        if (targetIndex < 0) { resetPgPaperDrag(); return; }
        const insertIndex = pointerAfter ? targetIndex + 1 : targetIndex;
        const nextIds = [...remaining];
        nextIds.splice(insertIndex, 0, dragId);
        if (nextIds.join('\n') === siblings.join('\n')) { resetPgPaperDrag(); return; }
        resetPgPaperDrag();
        const orderMap = new Map(nextIds.map((id, index) => [id, index]));
        for (const node of state.paperGallery.nodes ?? []) {
          if (orderMap.has(node.id)) node.order = orderMap.get(node.id);
        }
        // 手动顺序在「推荐优先」下生效，切换排序为推荐优先并即时重绘（保留当前页码）
        state.paperGallery.sort = 'recommend';
        const sortSelect = $('#pg-sort');
        if (sortSelect) sortSelect.value = 'recommend';
        renderPaperGallery();
        try {
          const result = await apiJson(`${API_V2}/papers/reorder`, {
            method: 'POST',
            body: { items: nextIds.map((id, index) => ({ id, order: index })) }
          });
          if (result.ok !== true) throw new Error(result.error || '排序保存失败');
          showToast('试卷顺序已保存');
        } catch (error) {
          showToast(`排序保存失败：${error.message}`);
          await loadPaperGallery();
        }
      });
    }

    // 精品卷详情页与三列右栏题卡交互同构：走 detail 的 ctx。
    // 独立详情页与内联详情各自一个 .pg-detail-list 容器，两处都绑定。
    $$('.pg-detail-list').forEach((pgDetailList) => {
      pgDetailList.addEventListener('click', (event) => {
        const detail = state.paperGallery.detail;
        if (!detail || state.space !== 'papers') return;
        const cartToggle = event.target.closest('[data-cart-toggle]');
        if (cartToggle) {
          // toggleCart 内部做局部同步（详情卡 + 操作条），不整块重建详情
          toggleCart(cartToggle.dataset.cartToggle);
          return;
        }
        const editOpen = event.target.closest('[data-edit-open]');
        if (editOpen) { openWorkbenchFor(editOpen.dataset.editOpen); return; }
        if (event.target.closest('a') || event.target.closest('.q-check')) return;
        const card = event.target.closest('.q-card');
        if (!card) return;
        const id = card.dataset.id;
        const ctx = paperDetailCtx();
        const next = !cardAnswersVisible(id, ctx);
        detail.answerOverrides.set(id, next);
        // 双态驻留卡只切 hidden；退化单态卡才重建本卡
        toggleCardAnswerVisibility(card, next, () => {
          const item = detail.items.find((entry) => entry.id === id);
          if (item) replaceCardNode(card, renderQuestionCard(item, paperDetailCtx()));
          else renderPaperDetail();
        });
      });
      pgDetailList.addEventListener('change', (event) => {
        const input = event.target.closest('input[data-select]');
        if (!input) return;
        toggleCart(input.dataset.select, input.checked);
      });

      const clearSimpleDrop = () => {
        pgDetailList.querySelectorAll('.pg-simple-item.is-drop-before,.pg-simple-item.is-drop-after').forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'));
      };
      const stopDetailDrag = () => {
        dragDetailItemId = null;
        dragDetailGroupKey = '';
        clearSimpleDrop();
        pgDetailList.querySelectorAll('.pg-simple-item.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
      };

      // 简化列表：原生拖拽排序（原顺序写库；按题型仅组内、写本地）
      pgDetailList.addEventListener('dragstart', (event) => {
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) return;
        const detail = state.paperGallery.detail;
        if (!detail || detail.style !== 'simple' || state.paperBusy) { event.preventDefault(); return; }
        clearDetailPreviewTimer();
        hideTrayPreview();
        dragDetailItemId = row.dataset.pgSimpleId || '';
        dragDetailGroupKey = row.dataset.pgGroup || '';
        row.classList.add('is-dragging');
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', dragDetailItemId);
        } catch { /* ignore */ }
      });

      pgDetailList.addEventListener('dragover', (event) => {
        if (dragDetailItemId === null) return;
        const detail = state.paperGallery.detail;
        if (!detail || detail.style !== 'simple') return;
        const scrollEl = pgDetailList.closest('.pg-detail-scroll');
        if (scrollEl) {
          const box = scrollEl.getBoundingClientRect();
          if (event.clientY < box.top + 44) scrollEl.scrollTop -= 14;
          else if (event.clientY > box.bottom - 44) scrollEl.scrollTop += 14;
        }
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) { clearSimpleDrop(); return; }
        const sameGroup = detail.view !== 'type' || (row.dataset.pgGroup || '') === dragDetailGroupKey;
        if (!sameGroup || row.dataset.pgSimpleId === dragDetailItemId) {
          clearSimpleDrop();
          try { event.dataTransfer.dropEffect = 'none'; } catch { /* ignore */ }
          return;
        }
        event.preventDefault();
        try { event.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
        clearSimpleDrop();
        const rect = row.getBoundingClientRect();
        row.classList.add(event.clientY < rect.top + rect.height / 2 ? 'is-drop-before' : 'is-drop-after');
      });

      pgDetailList.addEventListener('dragleave', (event) => {
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) return;
        if (event.relatedTarget && row.contains(event.relatedTarget)) return;
        row.classList.remove('is-drop-before', 'is-drop-after');
      });

      pgDetailList.addEventListener('drop', (event) => {
        if (dragDetailItemId === null) return;
        const row = event.target.closest?.('.pg-simple-item');
        const detail = state.paperGallery.detail;
        const fromId = dragDetailItemId;
        if (!row || !detail) { stopDetailDrag(); return; }
        const sameGroup = detail.view !== 'type' || (row.dataset.pgGroup || '') === dragDetailGroupKey;
        if (!sameGroup || row.dataset.pgSimpleId === fromId) { stopDetailDrag(); return; }
        event.preventDefault();
        const rect = row.getBoundingClientRect();
        const before = event.clientY < rect.top + rect.height / 2;
        const targetId = row.dataset.pgSimpleId || '';
        stopDetailDrag();
        pgMoveSimpleItem(fromId, targetId, before);
      });

      pgDetailList.addEventListener('dragend', stopDetailDrag);

      // 简化列表：悬停预览完整题卡（复用 #tray-preview，不拦截鼠标）
      pgDetailList.addEventListener('mouseover', (event) => {
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) return;
        if (event.relatedTarget && row.contains(event.relatedTarget)) return;
        const detail = state.paperGallery.detail;
        if (!detail || detail.style !== 'simple' || dragDetailItemId !== null) return;
        clearDetailPreviewTimer();
        detailPreviewId = row.dataset.pgSimpleId || '';
        if (!detailPreviewId) return;
        const point = { clientX: event.clientX, clientY: event.clientY };
        detailPreviewTimer = window.setTimeout(() => {
          detailPreviewTimer = 0;
          if (!detailPreviewId || dragDetailItemId !== null) return;
          const current = state.paperGallery.detail;
          if (!current || current.style !== 'simple') return;
          showTrayPreview(detailPreviewId, point, '', paperDetailCtx());
        }, 160);
      });

      pgDetailList.addEventListener('mousemove', (event) => {
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) return;
        if (trayPreviewId && row.dataset.pgSimpleId === trayPreviewId) placeTrayPreview(event);
      });

      pgDetailList.addEventListener('mouseout', (event) => {
        const row = event.target.closest?.('.pg-simple-item');
        if (!row) return;
        if (event.relatedTarget && row.contains(event.relatedTarget)) return;
        clearDetailPreviewTimer();
        hideTrayPreview();
      });

      pgDetailList.addEventListener('mouseleave', () => {
        clearDetailPreviewTimer();
        hideTrayPreview();
      });
    });

    $$('.pg-detail-scroll').forEach((scrollEl) => {
      scrollEl.addEventListener('scroll', () => {
        syncDetailScrollState(scrollEl);
        clearDetailPreviewTimer();
        hideTrayPreview();
        closeDetailMenus();
      }, { passive: true });
    });

    $('#filter-tree-tabs')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-filter-tree]'); if (!button) return;
      const tab = button.dataset.filterTree;
      state.filterTreeTab = ['knowledge', 'catalog'].includes(tab) ? tab : 'knowledge';
      state.filterTreeSearch = '';
      const searchInput = $('#filter-tree-search'); if (searchInput) searchInput.value = '';
      $$('#filter-tree-tabs [data-filter-tree]').forEach((entry) => entry.classList.toggle('is-active', entry === button));
      renderFilterTree();
      const treeBody = $('#filter-tree-body'); if (treeBody) treeBody.scrollTop = 0;
    });
    // 批量折叠/展开：只操作当前 tab 的两套 Set，不触碰 filters / loadBank
    document.addEventListener('click', (event) => {
      const btn = event.target.closest?.('[data-tree-bulk]');
      if (!btn || btn.disabled) return;
      const tab = state.filterTreeTab;
      if (!['knowledge', 'catalog'].includes(tab)) return;
      const data = tab === 'knowledge' ? state.filterTrees.knowledge : state.filterTrees.catalog;
      if (!data || state.filterTreeSearch.trim()) return;
      const { topKeys, innerKeys } = collectTreeKeys(tab);
      if (btn.dataset.treeBulk === 'collapse') {
        // 按当前 tab 精确移除，避免 clear() 误清 papers folder 的展开态
        for (const key of innerKeys) state.filterTreeExpanded.delete(key);
        for (const key of topKeys) state.filterTreeCollapsed.add(key);
      } else {
        for (const key of topKeys) state.filterTreeCollapsed.delete(key);
        for (const key of innerKeys) state.filterTreeExpanded.add(key);
      }
      renderFilterTree();
      if (btn.dataset.treeBulk === 'expand') {
        const rows = document.querySelectorAll('#filter-tree-body .filter-tree-row').length;
        if (rows > 800) showToast(`已展开 ${rows} 个节点`);
      }
    });
    $('#filter-tree-search')?.addEventListener('input', (event) => { state.filterTreeSearch = event.target.value; renderFilterTree(); });
    $('#filter-tree-body')?.addEventListener('click', (event) => {
      const action = event.target.closest('[data-paper-action]');
      if (action) {
        event.preventDefault(); event.stopPropagation();
        void handlePaperAction(action.dataset.paperAction, action.dataset.paperId ?? '');
        return;
      }
      const top = event.target.closest('[data-tree-top-toggle]');
      if (top) {
        event.preventDefault();
        event.stopPropagation();
        const key = top.dataset.treeTopToggle;
        if (state.filterTreeCollapsed.has(key)) state.filterTreeCollapsed.delete(key); else state.filterTreeCollapsed.add(key);
        renderFilterTree();
        return;
      }
      const toggle = event.target.closest('[data-tree-toggle]');
      if (toggle) {
        event.preventDefault();
        event.stopPropagation();
        const key = toggle.dataset.treeToggle;
        if (state.filterTreeExpanded.has(key)) state.filterTreeExpanded.delete(key); else state.filterTreeExpanded.add(key);
        renderFilterTree();
        return;
      }
      const label = event.target.closest('[data-tree-select]');
      if (!label) return;
      const kind = label.dataset.treeSelect;
      const id = label.dataset.treeId;
      // 四种树是四种浏览方式，互斥：切换维度时清掉其它维度的筛选，避免交叉筛出 0 题。
      if (kind === 'source') {
        state.filters.knowledgeGroups.clear();
        state.filters.catalog.clear();
        state.filters.paperId = '';
        if (state.filters.sources.has(id)) state.filters.sources.delete(id); else state.filters.sources.add(id);
      } else if (kind === 'paper') {
        state.filters.knowledgeGroups.clear();
        state.filters.catalog.clear();
        state.filters.sources.clear();
        state.filters.paperId = state.filters.paperId === id ? '' : id;
      } else {
        state.filters.sources.clear();
        state.filters.paperId = '';
        const set = kind === 'knowledge' ? state.filters.knowledgeGroups : state.filters.catalog;
        if (set.has(id)) set.delete(id); else set.add(id);
      }
      state.bank.page = 1;
      renderFilterTree(); void loadBank();
    });
    $('#filter-tree-body')?.addEventListener('change', (event) => {
      const check = event.target.closest('[data-paper-check]');
      if (!check) return;
      if (check.checked) state.paperChecked.add(check.dataset.paperCheck); else state.paperChecked.delete(check.dataset.paperCheck);
      const btn = $('#paper-batch-move');
      if (btn) btn.textContent = `⇥ 批量移动${state.paperChecked.size ? `（${state.paperChecked.size}）` : ''}`;
    });
    $('#filter-tree-selected')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tree-remove]'); if (!button) return;
      const kind = button.dataset.treeRemove;
      if (kind === 'source') state.filters.sources.delete(button.dataset.treeId);
      else if (kind === 'paper') state.filters.paperId = '';
      else {
        const set = kind === 'knowledge' ? state.filters.knowledgeGroups : state.filters.catalog;
        set.delete(button.dataset.treeId);
      }
      state.bank.page = 1; renderFilterTree(); void loadBank();
    });
    const reset = $('#filter-reset');
    if (reset) {
      reset.addEventListener('click', () => {
        state.filters = { type: 'all', track: new Set(), stage: new Set(), kind: new Set(), review: new Set(), knowledgeGroups: new Set(), catalog: new Set(), sources: new Set(), paperId: '', search: '' };
        state.bank.page = 1;
        if (search) search.value = '';
        renderFilterTree();
        loadBank();
        showToast('筛选已重置');
      });
    }

    document.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-filter-remove]');
      if (remove) {
        const name = remove.dataset.filterRemove;
        if (name === 'type') state.filters.type = 'all';
        else if (state.filters[name] instanceof Set) state.filters[name].delete(remove.dataset.filterValue ?? '');
        state.bank.page = 1;
        loadBank();
        return;
      }
      if (event.target.closest('[data-filter-clear]')) {
        state.filters = { type: 'all', track: new Set(), stage: new Set(), kind: new Set(), review: new Set(), knowledgeGroups: new Set(), catalog: new Set(), sources: new Set(), paperId: '', search: '' };
        state.bank.page = 1;
        renderFilterTree();
        const search = $('#bank-search'); if (search) search.value = '';
        loadBank();
      }
    });

    $('#meta-batch-start')?.addEventListener('click', () => setMetaBatchActive(!metaBatch.active));
    $('#meta-batch-open')?.addEventListener('click', openMetaBatchModal);
    $('#meta-batch-clear')?.addEventListener('click', () => { metaBatch.selected.clear(); renderBank(); });
    $('#meta-batch-exit')?.addEventListener('click', () => setMetaBatchActive(false));
    $('#meta-batch-close')?.addEventListener('click', closeMetaBatchModal);
    $('#meta-batch-cancel')?.addEventListener('click', closeMetaBatchModal);
    $('#meta-batch-apply')?.addEventListener('click', () => { void applyMetaBatch(); });
    $('#meta-batch-track')?.addEventListener('change', () => {
      const track = $('#meta-batch-track')?.value ?? '__keep__';
      const stage = $('#meta-batch-stage');
      if (stage) {
        stage.innerHTML = `<option value="__keep__" selected>不修改</option><option value="">清空</option>${metaBatchStages(track).map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('')}`;
      }
      updateMetaBatchPreview();
    });
    for (const id of ['meta-batch-stage','meta-batch-kind','meta-batch-review','meta-batch-type','meta-batch-difficulty','meta-batch-answer-source']) {
      $(`#${id}`)?.addEventListener('change', updateMetaBatchPreview);
    }
    for (const id of ['meta-batch-source','meta-batch-review-note','meta-batch-tags']) {
      $(`#${id}`)?.addEventListener('input', updateMetaBatchPreview);
    }

    // 题目精修
    $('#workbench-search')?.addEventListener('input', () => {
      window.clearTimeout(window.__wbSearchTimer);
      window.__wbSearchTimer = window.setTimeout(() => {
        workbenchState.filters.search = $('#workbench-search')?.value ?? '';
        workbenchState.page = 1; void loadWorkbench();
      }, 300);
    });
    for (const [id, key] of [['workbench-track','track'],['workbench-stage','stage'],['workbench-kind','kind'],['workbench-review','review'],['workbench-answer-source','answerSource'],['workbench-type','type']]) {
      $(`#${id}`)?.addEventListener('change', () => {
        workbenchState.filters[key] = $(`#${id}`)?.value ?? '';
        workbenchState.page = 1; void loadWorkbench();
      });
    }
    $('#workbench-refresh')?.addEventListener('click', () => { void loadWorkbench(); });    $('#trash-refresh')?.addEventListener('click', () => { void loadTrash(); });    // 判重徽标：悬停/移动时复用题库的题卡浮窗。
    for (const selector of ['#tex-segment-list']) {
      const holder = $(selector);
      if (!holder) continue;
      holder.addEventListener('mouseover', (event) => {
        const badge = event.target.closest('[data-dup-id]');
        if (!badge) return;
        if (event.relatedTarget && badge.contains(event.relatedTarget)) return;
        showTrayPreview(badge.dataset.dupId, event);
      });
      holder.addEventListener('mousemove', (event) => {
        if (event.target.closest('[data-dup-id]')) placeTrayPreview(event);
      });
      // 徽标自身的 mouseleave 才对应“移开即收”；只绑容器 mouseleave 时，
      // 指针从徽标移到容器空白处不会关闭预览。
      holder.addEventListener('mouseout', (event) => {
        const badge = event.target.closest('[data-dup-id]');
        if (!badge) return;
        const next = event.relatedTarget;
        if (next && (badge.contains(next) || next.closest?.('[data-dup-id]'))) return;
        hideTrayPreview();
      });
      holder.addEventListener('mouseleave', hideTrayPreview);
    }

    $('#trash-select-all')?.addEventListener('change', (event) => {
      const ids = trashState.items.map((item) => item.trashId);
      if (event.target.checked) ids.forEach((id) => trashState.selected.add(id));
      else ids.forEach((id) => trashState.selected.delete(id));
      renderTrash();
    });
    $('#trash-list')?.addEventListener('change', (event) => {
      const box = event.target.closest('[data-trash-select]'); if (!box) return;
      if (box.checked) trashState.selected.add(box.dataset.trashSelect); else trashState.selected.delete(box.dataset.trashSelect);
      renderTrash();
    });
    $('#trash-list')?.addEventListener('click', (event) => {
      if (event.target.closest('[data-trash-retry]')) { void loadTrash(); return; }
      const restore = event.target.closest('[data-trash-restore]');
      if (restore) { void restoreTrashItems([restore.dataset.trashRestore]); return; }
      const purge = event.target.closest('[data-trash-purge]');
      if (purge) { void purgeTrashItems([purge.dataset.trashPurge]); return; }
    });
    $('#trash-restore')?.addEventListener('click', () => { void restoreTrashItems([...trashState.selected]); });
    $('#trash-purge')?.addEventListener('click', () => { void purgeTrashItems([...trashState.selected]); });

    $('#workbench-list')?.addEventListener('click', (event) => {
      if (event.target.closest('[data-workbench-retry]')) { void loadWorkbench(); return; }
      const remove = event.target.closest('[data-wb-delete]');
      if (remove) {
        event.preventDefault(); event.stopPropagation();
        if (workbenchState.adapter !== 'staging') void deleteWorkbenchItems([remove.dataset.wbDelete]);
        return;
      }
      if (event.target.closest('[data-wb-select], .workbench-item-check')) return;
      const row = event.target.closest('[data-wb-id]'); if (row) selectWorkbench(row.dataset.wbId);
    });
    $('#workbench-list')?.addEventListener('change', (event) => {
      const box = event.target.closest('[data-wb-select]'); if (!box || workbenchState.adapter === 'staging') return;
      if (box.checked) workbenchBatch.add(box.dataset.wbSelect); else workbenchBatch.delete(box.dataset.wbSelect);
      renderWorkbenchList();
    });
    $('#workbench-select-all')?.addEventListener('change', (event) => {
      const ids = workbenchState.items.map((item) => item.id);
      if (event.target.checked) ids.forEach((id) => workbenchBatch.add(id));
      else ids.forEach((id) => workbenchBatch.delete(id));
      renderWorkbenchList();
    });
    $('#workbench-batch-delete')?.addEventListener('click', () => { void deleteWorkbenchItems([...workbenchBatch]); });
    $('#workbench-list')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest('[data-wb-select], [data-wb-delete]')) return;
      const row = event.target.closest('[data-wb-id]'); if (!row) return;
      event.preventDefault(); selectWorkbench(row.dataset.wbId);
    });
    $('#workbench-list')?.addEventListener('mouseover', (event) => {
      const row = event.target.closest('[data-wb-id]'); if (!row) return;
      if (row.classList.contains('workbench-item--selected')) { hideTrayPreview(); return; }
      if (event.relatedTarget && row.contains(event.relatedTarget)) return;
      showTrayPreview(row.dataset.wbId, event, 'top-right');
    });
    $('#workbench-list')?.addEventListener('mousemove', (event) => {
      if (event.target.closest('[data-wb-id]')) placeTrayPreview(event);
    });
    $('#workbench-list')?.addEventListener('mouseleave', hideTrayPreview);
    $('#workbench-pager-btns')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-page]'); if (!button) return;
      workbenchState.page = Number(button.dataset.wbPage) || 1; void loadWorkbench().then(() => scrollListToTop('#workbench-list'));
    });
    const isWorkbenchSearchTarget = (target) => Boolean(target?.closest?.('#wb-kp-tree-search, #wb-cat-tree-search, #wb-kp-search, #wb-catalog-input'));
    $('#workbench-editor')?.addEventListener('input', (event) => {
      if (isWorkbenchSearchTarget(event.target) || event.target.closest('#wb-tex')) return;
      workbenchSetDirty(true);
    });
    $('#workbench-editor')?.addEventListener('change', (event) => {
      if (isWorkbenchSearchTarget(event.target) || event.target.closest('#wb-tex')) return;
      workbenchSetDirty(true);
    });
    $('#workbench-editor')?.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-wb-chip]');
      if (!chip) return;
      const field = chip.dataset.wbChipField;
      const value = chip.dataset.wbChipValue;
      const hidden = $(`#wb-${field}`);
      if (!hidden) return;
      hidden.value = hidden.value === value ? '' : value;
      if (field === 'track') { $('#wb-stage').value = ''; workbenchStageOptions(hidden.value, ''); }
      syncWorkbenchChips();
      workbenchSetDirty(true);
    });
    $('#edit-preview-tabs')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-edit-pane]');
      if (button) switchEditPane(button.dataset.editPane);
    });
    bindMetaTreeSearchInput($('#wb-kp-tree-search'), () => $('#wb-kp-tree'));
    bindMetaTreeSearchInput($('#wb-cat-tree-search'), () => $('#wb-cat-tree'));
    $('#wb-kp-tree')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-kp-id]');
      const item = workbenchState.item;
      if (!button || !item) return;
      const id = button.dataset.wbKpId;
      const list = Array.isArray(item.knowledge) ? [...item.knowledge] : [];
      const index = list.findIndex((entry) => entry.id === id);
      if (index >= 0) list.splice(index, 1);
      else {
        if (list.length >= 3) { showToast('知识点已满 3 个，先移除一个'); return; }
        list.push({ library: button.dataset.wbKpLibrary || 'points', id, name: button.dataset.wbKpName || id, path: String(button.dataset.wbKpPath || '').split(' / ').filter(Boolean) });
      }
      item.knowledge = list;
      workbenchSetDirty(true);
      renderWorkbenchSelected();
    });
    $('#wb-cat-tree')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-cat-id]');
      const item = workbenchState.item;
      if (!button || !item) return;
      const id = button.dataset.wbCatId;
      const current = (item.catalog || [])[0];
      item.catalog = current?.id === id ? [] : [{ id, name: button.dataset.wbCatName || id, path: String(button.dataset.wbCatPath || '').split(' / ').filter(Boolean) }];
      workbenchSetDirty(true);
      renderWorkbenchSelected();
    });
    // 入库入口页：选择来源后进入对应卡片；卡片内「← 入库」返回入口。
    $$('[data-intake-back]').forEach((button) => button.addEventListener('click', () => setSmartTab('entry')));
    $('#entry-pick-pdf')?.addEventListener('click', () => $('#fast-pdf-file')?.click());
    $('#entry-pick-image')?.addEventListener('click', () => $('#fast-image-file')?.click());
    $('#entry-paste')?.addEventListener('click', () => { void entryPasteImage(); });
    $('#entry-pick-dir')?.addEventListener('click', () => $('#tex-dir-files')?.click());
    $('#entry-resume-fast')?.addEventListener('click', () => setSmartTab('crop'));
    $('#entry-resume-tex')?.addEventListener('click', () => setSmartTab('tex'));
    $('#workbench-tabs')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-tab]'); if (!button) return;
      switchWorkbenchTab(button.dataset.wbTab);
    });
    $('#wb-prev')?.addEventListener('click', () => editStep(-1));
    $('#wb-next')?.addEventListener('click', () => editStep(1));
    $('#wb-save-all')?.addEventListener('click', () => { void saveWorkbenchAll(); });
    $('#wb-clear')?.addEventListener('click', () => { void clearWorkbench(); });
    $('#wb-revert')?.addEventListener('click', () => { workbenchState.dirty = false; renderWorkbenchSelected(); });    $('#wb-provider')?.addEventListener('change', updateWorkbenchSolveButton);    $('#workbench-modal-close')?.addEventListener('click', () => closeWorkbenchModal());
    $('#workbench-modal-x')?.addEventListener('click', () => closeWorkbenchModal());
    $('#workbench-modal')?.addEventListener('cancel', (event) => { event.preventDefault(); closeWorkbenchModal(); });    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-workbench-close]')) { event.preventDefault(); event.stopPropagation(); closeWorkbenchModal(); }
    }, true);    $('#workbench-modal')?.addEventListener('click', (event) => {
      if (event.target.closest('[data-workbench-close]')) { event.preventDefault(); event.stopPropagation(); closeWorkbenchModal(); }
    }, true);
    // 编辑页 KaTeX 预览：图对齐按钮（hover 显现）+ 四角等比缩放
    $('#wb-katex-preview')?.addEventListener('click', (event) => {
      const alignBtn = event.target.closest('[data-fig-align]');
      if (alignBtn) {
        event.preventDefault(); event.stopPropagation();
        applyFigureAlign(Number(alignBtn.dataset.figIndex), alignBtn.dataset.figAlign);
        return;
      }
      const replaceBtn = event.target.closest('[data-fig-replace]');
      if (replaceBtn) {
        event.preventDefault(); event.stopPropagation();
        openFigureReplace(Number(replaceBtn.dataset.figReplace));
        return;
      }
      if (event.target.closest('[data-fig-resize]')) { event.preventDefault(); event.stopPropagation(); }
    });
    $('#wb-katex-preview')?.addEventListener('pointerdown', beginFigureResize);
    $('#wb-tex')?.addEventListener('input', workbenchTexInput);
    $('#wb-tex')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const node = event.currentTarget;
      const start = node.selectionStart; const end = node.selectionEnd;
      node.value = `${node.value.slice(0, start)}  ${node.value.slice(end)}`;
      node.selectionStart = node.selectionEnd = start + 2;
      workbenchTexInput();
    });
    $('#wb-tex-save')?.addEventListener('click', () => { void saveWorkbenchTex(); });
    $('#wb-preview')?.addEventListener('click', () => { void workbenchRunPreview(); });
    $('#wb-auto-preview')?.addEventListener('change', (event) => {
      workbenchState.source.auto = Boolean(event.target.checked);
      if (workbenchState.source.auto) workbenchSchedulePreview();
    });
    $('#wb-xelatex-preview')?.addEventListener('click', (event) => {
      const line = event.target.closest('[data-wb-preview-line]');
      if (line) focusWorkbenchTexLine(Number(line.dataset.wbPreviewLine));
    });
    $('#workbench-show-answers')?.addEventListener('change', () => {
      state.showAnswers = Boolean($('#workbench-show-answers')?.checked);
      renderWorkbenchSelected();
      renderWorkbenchList();
      workbenchRenderKatex();
    });

    $('#wb-solve')?.addEventListener('click', () => { void workbenchSolveStart(); });
    $('#wb-solve-cancel')?.addEventListener('click', () => { void workbenchSolveCancel(); });
    $('#wb-solve-history-toggle')?.addEventListener('click', () => { void loadWorkbenchSolveHistory(); });
    $('#wb-solve-history')?.addEventListener('click', (event) => {
      const row = event.target.closest('[data-wb-history-id]');
      if (!row) return;
      const id = row.querySelector('span')?.textContent ?? '';
      if (id) { const target = workbenchState.items.find((entry) => entry.id === id); if (target) { selectWorkbench(id); } }
    });
    $('#wb-solve-result')?.addEventListener('click', (event) => {
      if (event.target.closest('[data-wb-solve-apply]')) { void workbenchSolveApply(); return; }
    });
    $('#wb-solve-result')?.addEventListener('mouseover', (event) => {
      const trigger = event.target.closest('[data-wb-solve-preview]');
      if (trigger) showWorkbenchSolvePreview(event);
    });
    $('#wb-solve-result')?.addEventListener('mousemove', (event) => {
      if (event.target.closest('[data-wb-solve-preview]')) placeWorkbenchSolvePreview(event);
    });
    $('#wb-solve-result')?.addEventListener('mouseout', (event) => {
      const trigger = event.target.closest('[data-wb-solve-preview]');
      if (!trigger) return;
      if (event.relatedTarget && trigger.contains(event.relatedTarget)) return;
      hideWorkbenchSolvePreview();
    });
    const legacyKpSearch = $('#wb-kp-search');
    if (legacyKpSearch) {
      let legacyKpComposing = false;
      let legacyKpTimer = 0;
      const runLegacyKpSearch = (immediate = false) => {
        if (legacyKpComposing) return;
        window.clearTimeout(legacyKpTimer);
        const run = () => {
          legacyKpTimer = 0;
          if (!legacyKpComposing) void showWorkbenchKpResults(legacyKpSearch.value ?? '');
        };
        if (immediate || String(legacyKpSearch.value ?? '') === '') { run(); return; }
        legacyKpTimer = window.setTimeout(run, 60);
      };
      legacyKpSearch.addEventListener('compositionstart', () => { legacyKpComposing = true; });
      legacyKpSearch.addEventListener('compositionend', () => { legacyKpComposing = false; runLegacyKpSearch(true); });
      legacyKpSearch.addEventListener('input', (event) => {
        if (event.isComposing || legacyKpComposing) return;
        runLegacyKpSearch(String(legacyKpSearch.value ?? '') === '');
      });
    }
    $('#wb-kp-results')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-kp-index]');
      if (!button || !workbenchState.item) return;
      const points = JSON.parse(button.parentElement?.dataset.points || '[]');
      const point = points[Number(button.dataset.wbKpIndex)];
      if (!point) return;
      const knowledge = Array.isArray(workbenchState.item.knowledge) ? workbenchState.item.knowledge : [];
      if (!knowledge.some((entry) => entry.library === point.library && entry.id === point.id)) {
        knowledge.push({ library: point.library ?? '', id: point.id ?? '', name: point.name ?? '', path: point.path ?? [] });
        workbenchState.item.knowledge = knowledge;
        workbenchState.dirty = true;
        renderWorkbenchSelected();
      }
    });
    $('#wb-kp-chips')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-wb-kp-remove]');
      if (!button || !workbenchState.item) return;
      const index = Number(button.dataset.wbKpRemove);
      if (!Number.isInteger(index) || !Array.isArray(workbenchState.item.knowledge)) return;
      workbenchState.item.knowledge.splice(index, 1);
      workbenchState.dirty = true;
      renderWorkbenchSelected();
    });

    $('#wb-save')?.addEventListener('click', () => { void saveWorkbench(); });

    const showAnswers = $('#show-answers');
    if (showAnswers) {
      showAnswers.addEventListener('change', () => {
        state.showAnswers = showAnswers.checked;
        state.answerOverrides.clear();
        syncWorkbenchAnswerToggle();
        // 双态驻留：只切每张卡的 hidden，不整列重建题库
        applyBankAnswerVisibility();
      });
    }

    const selectAll = $('#select-all');
    if (selectAll) {
      selectAll.addEventListener('change', () => {
        if (metaBatch.active) {
          for (const item of state.bank.items) {
            if (selectAll.checked) metaBatch.selected.add(item.id);
            else metaBatch.selected.delete(item.id);
          }
          renderBank();
          return;
        }
        for (const item of state.bank.items) {
          if (selectAll.checked) {
            state.cart.add(item.id);
            state.cartData.set(item.id, item);
          } else {
            state.cart.delete(item.id);
            state.cartData.delete(item.id);
          }
        }
        writeCart();
        if (state.cart.size === 0) closeDrawer();
        renderBank();
        syncCartUI();
      });
    }

    const bindBankPager = (suffix = '') => {
      const pageSize = $(`#bank-page-size${suffix}`);
      const jump = $(`#bank-jump${suffix}`);
      const jumpGo = $(`#bank-jump-go${suffix}`);
      pageSize?.addEventListener('change', (event) => {
        state.bank.pageSize = Math.max(1, Math.min(100, Number(event.target.value) || 10));
        state.bank.page = 1;
        void loadBank().then(() => scrollListToTop('#bank-list'));
      });
      const jumpToPage = () => {
        if (!jump) return;
        const page = Math.max(1, Math.min(state.bank.pages, Math.trunc(Number(jump.value) || 1)));
        jump.value = '';
        state.bank.page = page;
        void loadBank().then(() => scrollListToTop('#bank-list'));
      };
      jumpGo?.addEventListener('click', jumpToPage);
      jump?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); jumpToPage(); }
      });
    };
    bindBankPager('');
    bindBankPager('-top');

    const bindBankPagerButtons = (selector) => {
      $(selector)?.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-page]');
        if (!button || button.disabled) return;
        const page = Number(button.dataset.page);
        if (!Number.isFinite(page) || page < 1 || page > state.bank.pages) return;
        state.bank.page = page;
        void loadBank().then(() => scrollListToTop('#bank-list'));
      });
    };
    bindBankPagerButtons('#bank-pager-btns');
    bindBankPagerButtons('#bank-pager-btns-top');

    const bankList = $('#bank-list');
    if (bankList) {
      bankList.addEventListener('click', (event) => {
        if (event.target.closest('[data-bank-retry]')) {
          loadBank();
          return;
        }
        const cartToggle = event.target.closest('[data-cart-toggle]');
        if (cartToggle) {
          toggleCart(cartToggle.dataset.cartToggle);
          return;
        }
        const editOpen = event.target.closest('[data-edit-open]');
        if (editOpen) {
          openWorkbenchFor(editOpen.dataset.editOpen);
          return;
        }
        const edit = event.target.closest('[data-edit-meta]');
        if (edit) {
          openMetaEditor(edit.dataset.editMeta);
          return;
        }
        if (event.target.closest('a') || event.target.closest('.q-check')) return;
        const card = event.target.closest('.q-card');
        if (card) {
          if (metaBatch.active) toggleMetaBatch(card.dataset.id);
          else {
            // 点题卡 = 显示/隐藏这道题的答案与解析（与右上角"加入试题栏"对调）
            const id = card.dataset.id;
            const next = !cardAnswersVisible(id);
            state.answerOverrides.set(id, next);
            // 双态驻留卡只切 hidden；退化单态卡才重建本卡
            toggleCardAnswerVisibility(card, next, () => {
              const item = state.bank.items.find((entry) => entry.id === id);
              if (item) replaceCardNode(card, renderQuestionCard(item));
              else renderBank();
            });
          }
        }
      });

      bankList.addEventListener('change', (event) => {
        const input = event.target.closest('input[data-select]');
        if (!input) return;
        if (metaBatch.active) toggleMetaBatch(input.dataset.select, input.checked);
        else toggleCart(input.dataset.select, input.checked);
      });
    }

    // 抽屉
    $('#drawer-open')?.addEventListener('click', () => openDrawer('cart'));
    $('#cart-goto-export')?.addEventListener('click', () => setDrawerTab('export'));
    $('#cart-launcher')?.addEventListener('click', () => openDrawer('cart'));
    $('#drawer-close')?.addEventListener('click', () => closeDrawer());
    $('#drawer-scrim')?.addEventListener('click', () => closeDrawer());

    $$('[data-drawer-tab]').forEach((button) => {
      button.addEventListener('click', () => setDrawerTab(button.dataset.drawerTab));
    });
    $$('[data-export-mode]').forEach((button) => {
      button.addEventListener('click', () => setExportMode(button.dataset.exportMode));
    });
    $$('[data-card-source]').forEach((button) => {
      button.addEventListener('click', () => setCardSource(button.dataset.cardSource));
    });
  /** 答案版互斥矩阵（决策 3）：勾选答案版后禁用并清除答区控件；取消时恢复勾选前状态。 */
  function applyCardAnswerUi(on) {
    const force = $('#card-force-next');
    const grid = $('#card-id-grid');
    const minAnswer = $('#card-min-answer');
    const pages = $('#card-answer-pages');
    const hint = $('#card-answer-hint');
    if (on) {
      if (!cardAnswerPrev) cardAnswerPrev = { forceNext: Boolean(force?.checked), idGrid: grid?.value || 'first' };
      if (force) { force.checked = false; force.disabled = true; }
      if (grid) { grid.value = 'none'; grid.disabled = true; }
      if (minAnswer) minAnswer.disabled = true;
      if (pages) pages.disabled = true;
      if (hint) hint.hidden = false;
    } else {
      if (force) { force.disabled = false; force.checked = cardAnswerPrev?.forceNext === true; }
      if (grid) { grid.disabled = false; grid.value = cardAnswerPrev?.idGrid || 'first'; }
      if (minAnswer) minAnswer.disabled = false;
      if (pages) pages.disabled = false;
      cardAnswerPrev = null;
      if (hint) hint.hidden = true;
    }
    syncExportRun();
  }

  function exportConfigFromForm() {
    return {
      template: $('#paper-template')?.value === 'guaLearningPlan' ? 'guaLearningPlan' : 'guaExam',
      title: String($('#paper-title')?.value || '').trim().slice(0, 120),
      paperInfo: String($('#paper-info')?.value || '').trim().slice(0, 200),
      groupBy: $('#paper-group')?.value || 'none',
      printAnswer: $('#paper-answer')?.checked === true,
      compile: $('#paper-compile')?.checked === true,
      clean: $('#paper-clean')?.checked !== true
    };
  }

  function applyExportConfigToForm(config) {
    if (!config) return;
    const template = $('#paper-template'); if (template) template.value = config.template === 'guaLearningPlan' ? 'guaLearningPlan' : 'guaExam';
    const title = $('#paper-title'); if (title) title.value = config.title ?? '';
    const paperInfo = $('#paper-info'); if (paperInfo) paperInfo.value = typeof config.paperInfo === 'string' ? config.paperInfo : '';
    const group = $('#paper-group'); if (group) group.value = config.groupBy || 'none';
    const answer = $('#paper-answer'); if (answer) answer.checked = config.printAnswer === true;
    const compile = $('#paper-compile'); if (compile) compile.checked = config.compile !== false;
    const clean = $('#paper-clean'); if (clean) clean.checked = config.clean === false;
    syncGroupLabel();
  }

    $('#card-filter-limit')?.addEventListener('input', syncExportRun);
    $('#card-answer')?.addEventListener('change', (event) => applyCardAnswerUi(event.target.checked === true));
    $('#bank-select-filtered')?.addEventListener('click', async () => {
      try {
        const selection = await buildFilterSelection({ full: false });
        showToast(`已选择当前筛选 ${selection.count} 题（跨页）`);
      } catch (error) { showToast(`选择筛选结果失败：${error?.message ?? error}`); }
    });
    $('#bank-export-filtered')?.addEventListener('click', async () => {
      try {
        if (!state.selection || selectionIsStale()) await buildFilterSelection({ full: false });
        if (!state.selection || state.selection.count === 0) { showToast('当前筛选没有题目'); return; }
        openDrawer('export');
        setExportMode('project');
      } catch (error) { showToast(`导出当前筛选失败：${error?.message ?? error}`); }
    });
    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-selection-action]');
      if (button) { event.preventDefault(); void handleSelectionAction(button.dataset.selectionAction); }
    });

    $('#cart-clear')?.addEventListener('click', clearCart);
    // 失效题检测与一键清理（评审 P2-06）：按当前试题栏题目询问题库真源
    $('#cart-check-invalid')?.addEventListener('click', async () => {
      const ids = [...state.cart];
      if (ids.length === 0) { showToast('试题栏还是空的'); return; }
      const result = await apiJson(`${API_V2}/selection/resolve`, { method: 'POST', body: { mode: 'ids', ids } });
      if (result.ok !== true) { showToast(result.message || result.error || '检测失败'); return; }
      const missing = Array.isArray(result.missingIds) ? result.missingIds.map(String) : [];
      if (missing.length === 0) { showToast(`已检查 ${ids.length} 题，没有失效题`); return; }
      const choice = await askChoice({
        title: `发现 ${missing.length} 道失效题`,
        hint: `以下题号在题库中已不存在：${missing.slice(0, 12).join('、')}${missing.length > 12 ? ' 等' : ''}。可从试题栏一键移除（不影响题库）。`,
        choices: [{ value: 'ok', label: '移除失效题', kind: 'primary' }, { value: 'cancel', label: '暂不处理' }]
      });
      if (choice !== 'ok') return;
      for (const id of missing) { state.cart.delete(id); state.cartData.delete(id); }
      writeCart();
      renderBank();
      syncCartUI();
      showToast(`已移除 ${missing.length} 道失效题`);
    });
    $('#cart-save-paper')?.addEventListener('click', () => handlePaperAction('save-cart'));
    $('#tray-sort-id')?.addEventListener('click', () => reorderCart('id'));
    $('#tray-reverse')?.addEventListener('click', () => reorderCart('reverse'));

    const cartList = $('#cart-list');
    if (cartList) {
      cartList.addEventListener('click', (event) => {
        const move = event.target.closest('[data-cart-move]');
        if (move) {
          moveCartItem(move.dataset.cartMove, Number(move.dataset.move));
          return;
        }
        const remove = event.target.closest('[data-remove]');
        if (remove) toggleCart(remove.dataset.remove, false);
      });

      cartList.addEventListener('mouseover', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row) return;
        if (event.relatedTarget && row.contains(event.relatedTarget)) return;
        showTrayPreview(row.dataset.cartId, event);
      });

      cartList.addEventListener('mousemove', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row || row.dataset.cartId !== trayPreviewId) return;
        placeTrayPreview(event);
      });

      cartList.addEventListener('mouseout', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row) return;
        if (event.relatedTarget && row.contains(event.relatedTarget)) return;
        hideTrayPreview();
      });

      cartList.addEventListener('scroll', hideTrayPreview, { passive: true });

      cartList.addEventListener('dragstart', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row) return;
        hideTrayPreview();
        dragCartId = row.dataset.cartId;
        event.dataTransfer.effectAllowed = 'move';
      });

      cartList.addEventListener('dragover', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        row.classList.add('is-drop');
      });

      cartList.addEventListener('dragleave', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (row) row.classList.remove('is-drop');
      });

      cartList.addEventListener('drop', (event) => {
        const row = event.target.closest('[data-cart-id]');
        if (!row) return;
        event.preventDefault();
        row.classList.remove('is-drop');
        dropCartItem(dragCartId, row.dataset.cartId);
        dragCartId = null;
      });

      cartList.addEventListener('dragend', () => {
        dragCartId = null;
        $$('#cart-list .is-drop').forEach((node) => node.classList.remove('is-drop'));
      });
    }

    const paperGroup = $('#paper-group');
    const syncGroupLabel = () => {
      const label = paperGroup?.selectedOptions?.[0]?.textContent ?? '不分组';
      setText('export-group-label', label);
    };
    paperGroup?.addEventListener('change', syncGroupLabel);
    if (!applyExportPrefs()) {
      setExportMode('project');
      setCardSource('cart');
    }
    syncGroupLabel();
    syncExportRun();
    // 导出面板任意改动（输入/下拉/开关/模式切换）都记忆到 localStorage
    let prefsTimer = 0;
    const queueSavePrefs = () => { window.clearTimeout(prefsTimer); prefsTimer = window.setTimeout(saveExportPrefs, 200); };
    $('[data-drawer-panel="export"]')?.addEventListener('change', queueSavePrefs);
    $('[data-drawer-panel="export"]')?.addEventListener('input', queueSavePrefs);
    document.addEventListener('click', (event) => { if (event.target.closest?.('[data-export-mode]')) queueSavePrefs(); });

    $('#export-run')?.addEventListener('click', async () => {
      const mode = exportMode();
      const selection = state.selection;
      const conditionMode = mode === 'cards' && cardSource() === 'filter' && !selection;
      // 任何阻断/报错前先清空上次成功结果（决策 2 反馈一致性）
      const resultBox = $('#export-result');
      if (resultBox) { resultBox.hidden = true; resultBox.innerHTML = ''; resultBox.className = 'export-result'; }
      if (selection && selection.signature !== filtersSignature(state.filters)) {
        showToast('筛选条件已变化，请重新统计');
        syncExportRun();
        return;
      }
      if (!conditionMode) {
        const count = selection ? selection.count : state.cart.size;
        if (count === 0) {
          setDrawerTab('cart');
          showToast(mode === 'cards' ? '先勾选几道题，再生成答题卡' : '先勾选几道题，再导出工程');
          return;
        }
        if (mode === 'cards' && count > CARD_BATCH_LIMIT) {
          showToast(`单批答题卡最多 ${CARD_BATCH_LIMIT} 题，当前 ${count} 题（超出 ${count - CARD_BATCH_LIMIT} 题），请减少题目后重试；工程导出不受此限制。`);
          syncExportRun();
          return;
        }
      }
      const button = $('#export-run');
      const node = $('#export-result');
      if (node) {
        node.hidden = true;
        node.innerHTML = '';
        node.className = 'export-result';
      }
      button.disabled = true;
      const restore = setLoading(button, mode === 'project' && $('#paper-compile')?.checked ? '导出并编译…' : mode === 'cards' ? '生成答题卡…' : '导出中…');
      if (mode === 'cards') {
        try {
          const parseNumberList = (value) => String(value || '').split(',').map((x) => x.trim()).filter(Boolean)
            .map(Number).filter((n) => Number.isFinite(n) && n >= 0).slice(0, 500);
          const points = parseNumberList($('#card-points')?.value);
          const minutes = parseNumberList($('#card-minutes')?.value);
          const pagesRaw = String($('#card-answer-pages')?.value || '0').trim();
          const answerOn = $('#card-answer')?.checked === true;
          const startRaw = Number($('#card-start')?.value || 1);
          const start = Number.isInteger(startRaw) && startRaw >= 1 && startRaw <= 999 ? startRaw : 1;
          const minRaw = Number($('#card-min-answer')?.value || 30);
          const minAnswer = Math.min(120, Math.max(15, Number.isFinite(minRaw) ? minRaw : 30));
          const body = {
            title: $('#card-title')?.value.trim() || '',
            start,
            answer: answerOn,
            points,
            minutes
          };
          // 决策 3：答案版提交体不含 forceNext / answerPages / minAnswer / idGrid
          if (!answerOn) {
            body.minAnswer = minAnswer;
            body.answerPages = /^\d+(,\d+)*$/.test(pagesRaw) && pagesRaw.length <= 200 ? pagesRaw : '0';
            const gridValue = $('#card-id-grid')?.value || 'first';
            body.idGrid = ['first', 'all', 'none'].includes(gridValue) ? gridValue : 'first';
            body.forceNext = $('#card-force-next')?.checked === true;
          }
          if (conditionMode) {
            body.source = $('#card-filter-source')?.value.trim() || '';
            body.track = $('#card-filter-track')?.value.trim() || '竞赛';
            body.type = $('#card-filter-type')?.value.trim() || '计算题';
            body.limit = Number($('#card-filter-limit')?.value || 10);
          } else {
            let ids = [...state.cart];
            if (selection) {
              const resolved = await fullSelectionResolve();
              ids = (resolved.items ?? []).filter((entry) => entry && entry.id && entry.exists !== false).map((entry) => entry.id);
              // 去重保序后 >100：前端提前拦截，不发请求（决策 2）
              ids = [...new Set(ids)];
              if (ids.length > CARD_BATCH_LIMIT) throw new Error(`单批答题卡最多 ${CARD_BATCH_LIMIT} 题，当前 ${ids.length} 题（超出 ${ids.length - CARD_BATCH_LIMIT} 题），请减少题目后重试；工程导出不受此限制。`);
            }
            body.ids = ids;
          }
          const created = await apiJson(`${API_V2}/judge/cards`, { method: 'POST', body });
          if (created.ok !== true) throw new Error(created.message || created.error || '创建答题卡任务失败');
          let job = created.job;
          void judgeCardsLoad();
          const started = Date.now();
          let pollMissing = false;
          let pollUncertain = false;
          let netFails = 0;
          for (let i = 0; i < 900 && job.status === 'running'; i += 1) {
            button.textContent = `生成答题卡… ${Math.round((Date.now() - started) / 1000)}s`;
            await new Promise((r) => setTimeout(r, 1000));
            const stateResult = await apiJson(`${API_V2}/judge/cards/${encodeURIComponent(job.id)}`);
            if (stateResult.ok === true) {
              netFails = 0;
              job = stateResult.job;
            } else if (stateResult.code === 'http-404') {
              // 任务被删除 / 不存在：立即结束，不再空转 15 分钟（评审 P1-05）
              pollMissing = true;
              break;
            } else {
              netFails += 1;
              if (netFails >= 3) { pollUncertain = true; break; }
            }
          }
          if (job.status === 'done' || job.status === 'partial') {
            const count = Number(job.count) || (job.ids || []).length;
            const partial = job.status === 'partial';
            renderCardExportPdf(job);
            showToast(partial ? `部分答题卡已生成（${count}/${Number(job.requested) || (job.ids || []).length}），请查看失败题` : '答题卡已生成，可直接下载 PDF');
            void judgeCardsLoad();
          } else if (pollMissing) {
            showExportResult({ ok: false, message: '答题卡任务不存在（批次可能已被删除），请到「判卷 → 出卡」确认，或重新生成。' });
            void judgeCardsLoad();
          } else if (pollUncertain) {
            showExportResult({ ok: false, message: '连续无法确认答题卡任务状态（网络波动），任务可能仍在后台运行：请到「判卷 → 出卡」查看进度并下载。' });
            void judgeCardsLoad();
          } else if (job.status === 'cancelled') {
            showExportResult({ ok: false, message: '答题卡任务已取消' });
            void judgeCardsLoad();
          } else if (job.status === 'failed') {
            showExportResult({ ok: false, message: job.error || '答题卡生成失败' });
            void judgeCardsLoad();
          } else {
            showExportResult({ ok: false, message: '答题卡还在生成（已超过 15 分钟），任务没有丢：去「判卷 → 出卡」能看到进度并下载。' });
          }
        } catch (error) { showExportResult({ ok: false, message: String(error?.message ?? error) }); }
        finally { restore(); syncExportRun(); }
        return;
      }
      let projectIds = [...state.cart];
      if (selection) {
        const resolved = await fullSelectionResolve();
        projectIds = (resolved.items ?? []).filter((entry) => entry && entry.id && entry.exists !== false).map((entry) => entry.id);
        projectIds = [...new Set(projectIds)];
      }
      const body = {
        ids: projectIds,
        template: $('#paper-template')?.value === 'guaLearningPlan' ? 'guaLearningPlan' : 'guaExam',
        title: $('#paper-title')?.value.trim() || '物理题库导出',
        paperInfo: $('#paper-info')?.value.trim().slice(0, 200) || '',
        printAnswer: $('#paper-answer')?.checked === true,
        groupBy: paperGroup?.value || 'none',
        compile: $('#paper-compile')?.checked === true,
        clean: $('#paper-clean')?.checked !== true
      };
      try {
        const result = await buildProject(body);
        showExportResult(result);
        if (result.ok === true) {
          showToast(`已导出 ${result.count} 题`);
          configCache = null;
          refreshDashboard({ silent: true });
          // 导出后存为精品试卷：用本次生效的 ids 与 exportConfig（决策 5）
          if ($('#paper-save-as-paper')?.checked === true) {
            const exportConfig = exportConfigFromForm();
            const name = (exportConfig.title || $('#paper-title')?.value.trim() || `试卷 ${new Date().toISOString().slice(0, 10)}`).slice(0, 120);
            try {
              const saved = await apiJson(`${API_V2}/papers/nodes`, { method: 'POST', body: { type: 'paper', name, parent: null, ids: projectIds, exportConfig } });
              if (saved.ok === true) { await loadPapers(); showToast(`同时存为精品试卷（${projectIds.length} 题）`); }
              else showToast(`试卷保存失败：${saved.message || saved.error || '未知错误'}`);
            } catch (error) { showToast(`试卷保存失败：${error.message}`); }
          }
        } else {
          showToast(result.message || '导出失败');
        }
      } catch (error) {
        showExportResult({ ok: false, message: String(error?.message ?? error) });
        showToast(error?.message || '导出失败');
      } finally {
        restore();
        syncExportRun();
      }
    });

    const tagInput = $('#meta-tags');
    const tagBox = tagInput?.closest('.tag-input');
    tagInput?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const value = tagInput.value.trim();
      if (!value) return;
      const chip = document.createElement('span');
      chip.textContent = value;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      chip.append(remove);
      tagBox?.insertBefore(chip, tagInput);
      tagInput.value = '';
    });
    tagBox?.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (button) button.closest('span')?.remove();
    });

    // 设置
    $('#ollama-test')?.addEventListener('click', testOllama);
    $('#ollama-refresh')?.addEventListener('click', async () => {
      const button = $('#ollama-refresh');
      const restore = setLoading(button, '刷新中…');
      const result = await refreshOllama({ silent: true });
      restore();
      if (result.ok === true && result.running === true) {
        showToast(`已刷新 · ${(result.models ?? []).length} 个模型可用`);
      } else {
        showToast(result.message || 'Ollama 未运行，可点击启动服务');
      }
    });
    $('#ollama-start')?.addEventListener('click', () => controlOllama('start'));
    $('#ollama-stop')?.addEventListener('click', () => controlOllama('stop'));
    $('#ollama-endpoint')?.addEventListener('change', () => refreshOllama({ silent: true }));
    $('#external-add')?.addEventListener('click', () => openExternalForm());
    $('#external-cancel')?.addEventListener('click', closeExternalForm);
    $('#external-form')?.addEventListener('submit', saveExternalProvider);
    $('#external-test')?.addEventListener('click', testExternalForm);
    $('#external-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-external-action]');
      if (!button) return;
      const provider = externalProviders.find((item) => item.id === button.dataset.id);
      if (!provider) return;
      if (button.dataset.externalAction === 'edit') openExternalForm(provider);
      else if (button.dataset.externalAction === 'delete') deleteExternalProvider(provider);
      else if (button.dataset.externalAction === 'test') testExternalSaved(provider, button);
    });
    $('#tex-env-refresh')?.addEventListener('click', async () => {
      const button = $('#tex-env-refresh');
      const restore = setLoading(button, '');
      await refreshEnvironment({ silent: false });
      restore();
    });
    $('#about-check')?.addEventListener('click', () => showToast('当前已是最新预览版 · 2.2.0'));

    // 命令面板
    $('#search-open')?.addEventListener('click', openPalette);
    $('#palette-scrim')?.addEventListener('click', (event) => {
      if (event.target === $('#palette-scrim')) closePalette();
    });
    $('#palette-search')?.addEventListener('input', (event) => filterPalette(event.target.value));
    $$('#palette-list .palette-item').forEach((item) => {
      item.addEventListener('click', () => executeCommand(item.dataset.command));
      item.addEventListener('mouseenter', () => {
        const items = visiblePaletteItems();
        setPaletteActive(items.indexOf(item));
      });
    });

    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (state.paletteOpen) closePalette();
        else openPalette();
        return;
      }

      if (state.paletteOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closePalette();
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setPaletteActive(paletteActive + 1);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setPaletteActive(paletteActive - 1);
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          visiblePaletteItems()[paletteActive]?.click();
          return;
        }
      }

      if (event.key === 'Escape' && state.drawerOpen) {
        event.preventDefault();
        closeDrawer();
        return;
      }

      if (event.key === '/' && !typing && state.space === 'bank') {
        event.preventDefault();
        $('#bank-search')?.focus();
      }
    });

    window.addEventListener('hashchange', () => {
      navigate(parseHash(), { fromHash: true });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 常用工具                                                            */
  /* ------------------------------------------------------------------ */

  const FAVORITES_KEY = 'physics-bank-v2.favorites';
  const FAVORITE_TOOLS = TOOL_REGISTRY;
  const favoritesState = { ids: [], ready: false };
  function favoriteTool(id) { const tool = FAVORITE_TOOLS.find((entry) => entry.id === id) ?? null; return tool && toolAllowed(tool.id) ? tool : null; }
  function saveFavorites() {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favoritesState.ids)); } catch { /* ignore */ }
    try {
      fetch('/physics-bank-v2/prefs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ favorites: favoritesState.ids }), keepalive: true
      }).catch(() => {});
    } catch { /* ignore */ }
  }
  function renderFavorites() {
    const box = $('#sidebar-favorites'); const list = $('#sidebar-favorites-list');
    const topbar = $('#topbar-favorites');
    const tools = favoritesState.ids.map(favoriteTool).filter(Boolean);
    if (box && list) {
      box.hidden = tools.length === 0;
      const count = $('#sidebar-favorites-count'); if (count) count.textContent = `${tools.length}/5`;
      list.replaceChildren();
      for (const tool of tools) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'sidebar-favorite'; button.title = `打开 ${tool.label}`;
        const icon = document.createElement('span'); icon.className = 'sidebar-favorite-icon'; icon.innerHTML = `<svg class="icon"><use href="#i-${tool.icon}"></use></svg>`;
        const label = document.createElement('span'); label.className = 'sidebar-favorite-label'; label.textContent = tool.label;
        const remove = document.createElement('em'); remove.textContent = '×'; remove.title = '移出常用';
        remove.addEventListener('click', (event) => { event.stopPropagation(); favoritesState.ids = favoritesState.ids.filter((id) => id !== tool.id); saveFavorites(); renderFavorites(); renderFavoriteButtons(); });
        button.append(icon, label, remove); button.addEventListener('click', () => tool.open()); list.appendChild(button);
      }
    }
    if (topbar) {
      topbar.hidden = tools.length === 0;
      topbar.replaceChildren();
      for (const tool of tools) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'topbar-favorite'; button.title = tool.label; button.setAttribute('aria-label', tool.label);
        button.innerHTML = `<svg class="icon"><use href="#i-${tool.icon}"></use></svg><span>${escapeHtml(tool.label)}</span>`;
        button.addEventListener('click', () => tool.open()); topbar.appendChild(button);
      }
    }
  }
  function renderFavoriteButtons() {
    for (const tool of FAVORITE_TOOLS) {
      const on = favoritesState.ids.includes(tool.id);
      const card = document.querySelector(tool.selector);
      const button = card?.querySelector('.tool-fav');
      if (button) { button.classList.toggle('is-on', on); button.textContent = on ? '★' : '☆'; button.title = on ? '从常用工具移除' : '加入常用工具'; button.setAttribute('aria-pressed', String(on)); }
    }
  }
  function toggleFavorite(id) {
    const tool = favoriteTool(id); if (!tool) return;
    if (favoritesState.ids.includes(id)) favoritesState.ids = favoritesState.ids.filter((item) => item !== id);
    else if (favoritesState.ids.length >= 5) { showToast('常用工具最多 5 个'); return; }
    else favoritesState.ids = [...favoritesState.ids, id];
    saveFavorites(); renderFavorites(); renderFavoriteButtons();
  }
  function mountFavoriteButtons() {
    for (const tool of FAVORITE_TOOLS) {
      const card = document.querySelector(tool.selector);
      if (!card || card.querySelector('.tool-fav')) continue;
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'tool-fav'; button.textContent = '☆'; button.dataset.toolFav = tool.id;
      button.title = '加入常用工具'; button.setAttribute('aria-label', '加入常用工具');
      button.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); toggleFavorite(tool.id); });
      card.appendChild(button);
    }
  }
  async function initFavorites() {
    mountFavoriteButtons();
    let ids = [];
    try { const raw = localStorage.getItem(FAVORITES_KEY); const parsed = raw ? JSON.parse(raw) : []; if (Array.isArray(parsed)) ids = parsed; } catch { /* ignore */ }
    favoritesState.ids = [...new Set(ids.map(normalizeToolId).filter(Boolean))].slice(0, 5);
    renderFavorites(); renderFavoriteButtons();
    try {
      const data = await apiJson('/physics-bank-v2/prefs');
      if (data.ok === true && Array.isArray(data.favorites)) {
        favoritesState.ids = [...new Set(data.favorites.map(normalizeToolId).filter(Boolean))].slice(0, 5);
        renderFavorites(); renderFavoriteButtons();
      }
    } catch { /* use local */ }
    favoritesState.ready = true;
  }


  /* ------------------------------------------------------------------ */
  /* PDF / IMG 快速入库                                                  */
  /* ------------------------------------------------------------------ */

  const FAST_TEXT_WIDTH_CM = 15.6;
  const fastState = {
    pages: [],
    page: 0,
    pageCount: 0,
    pdfData: '',
    pdfToken: '',
    docKey: '',
    sourceKind: '',      // 'pdf' | 'image' | ''
    sourceData: '',      // 原始导入文件 data URL（整份 PDF / 整张图片识别提交用）
    deskewCache: new Map(),
    pageLoading: false,
    mode: 'draw',
    pan: null,
    sourceName: '',
    zoom: 1,
    questions: [],       // 仅保留一个框选容器（regions 存当前全部框选；不再有逐题队列）
    activeId: '',
    busy: false,
    job: null,
    notice: null,
    drag: null,
    boxDrag: null,
    selectedRegionId: '',
    textTab: 'ocr',      // 兼容 fig-replace 快照字段（已不再使用）
    solve: null
  };

  /** 框选持久化已移除（逐题队列下线）；保留空实现供 fig-replace 等既有调用兼容。 */
  function fastSaveQueue() { /* 框选不再写入 localStorage */ }

  function fastActiveQuestion() {
    return fastState.questions[0] ?? null;
  }

  /** 单一框选容器：页面上的所有框（题干文本 / 题图 / 选项图）都记在这里。 */
  function fastEnsureQuestion() {
    if (!fastState.questions[0]) {
      fastState.questions = [{ id: 'fq-selection', label: '选区', regions: [] }];
      fastState.activeId = 'fq-selection';
    }
    return fastState.questions[0];
  }

  function fastPageData() {
    return fastState.pages[fastState.page]?.data ?? '';
  }

  function fastPageRegion(region) {
    return region.page === fastState.page;
  }

  function fastRenderPages() {
    const total = fastState.pageCount || fastState.pages.length;
    const input = $('#fast-page'); if (input) { input.max = String(Math.max(1, total)); input.value = String(fastState.page + 1); }
    setText('fast-page-total', `/ ${total}`);
    setText('fast-page-state', fastState.sourceName === '' ? '未选择文件' : `${fastState.sourceName} · 第 ${total === 0 ? 0 : fastState.page + 1} / ${total} 页`);
    const empty = $('#fast-empty'); const stage = $('#fast-stage');
    if (!empty || !stage) return;
    const hasPage = fastState.pages.length > 0 && fastPageData() !== '';
    empty.hidden = hasPage;
    stage.hidden = !hasPage;
    if (!hasPage) return;
    const image = $('#fast-page-image');
    if (image && image.getAttribute('src') !== fastPageData()) image.src = fastPageData();
    stage.style.width = `${Math.round(fastState.zoom * 100)}%`;
    setText('fast-zoom-label', `${Math.round(fastState.zoom * 100)}%`);
    fastRenderBoxes();
  }

  function fastRenderBoxes() {
    const overlay = $('#fast-overlay');
    if (!overlay) return;
    const holder = fastActiveQuestion();
    const regions = holder ? holder.regions.filter(fastPageRegion) : [];
    overlay.innerHTML = regions.map((region) => {
      const image = $('#fast-page-image');
      const nw = image?.naturalWidth || 1; const nh = image?.naturalHeight || 1;
      const label = region.type === 'text' ? '题干' : region.type === 'option' ? '选项图' : '题图';
      return `<div class="fast-box${region.id === fastState.selectedRegionId ? ' is-active' : ''}" data-fast-region="${escapeHtml(region.id)}" data-type="${region.type}" style="left:${region.x / nw * 100}%;top:${region.y / nh * 100}%;width:${region.w / nw * 100}%;height:${region.h / nh * 100}%"><span>${escapeHtml(label)}</span><i class="fast-handle" data-fast-handle="nw"></i><i class="fast-handle" data-fast-handle="ne"></i><i class="fast-handle" data-fast-handle="sw"></i><i class="fast-handle" data-fast-handle="se"></i></div>`;
    }).join('');
  }

  function fastSelectedMode() {
    const checked = document.querySelector('input[name="fast-recognize-mode"]:checked');
    return checked?.value ?? '';
  }

  function fastSyncRecognizeControls() {
    const mode = fastSelectedMode();
    const regions = fastActiveQuestion()?.regions ?? [];
    const provider = String($('#fast-model')?.value ?? '');
    const busy = fastState.busy === true;
    const selectedAvailable = mode === 'pdf_full' ? (fastState.sourceKind === 'pdf' && fastState.sourceData !== '')
      : mode === 'image_full' ? (fastState.sourceKind === 'image' && fastState.sourceData !== '')
      : mode === 'selection' ? regions.some((region) => region.type === 'text')
      : false;
    const submit = $('#fast-submit');
    if (submit) submit.disabled = busy || !mode || !selectedAvailable || !provider;
    const cancel = $('#fast-cancel');
    if (cancel) cancel.hidden = !(busy && fastState.job?.id);
    const clear = $('#fast-clear-regions');
    if (clear) clear.disabled = busy || regions.length === 0;
    const status = $('#fast-recognize-status');
    if (status && !busy && !fastState.notice?.text) {
      status.textContent = mode === 'pdf_full' ? '已选择：整份 PDF 识别'
        : mode === 'image_full' ? '已选择：整张图片识别'
        : mode === 'selection' ? '已选择：框选区域' : '先选择 PDF 或图片';
      status.classList.remove('is-bad');
    }
  }

  /** 题目队列：只负责选择三种识别方式 + 管理框选区域，不再展示逐题流程。 */
  function fastRenderQueue() {
    const holder = fastActiveQuestion();
    const regions = holder?.regions ?? [];
    const textCount = regions.filter((region) => region.type === 'text').length;
    const figureCount = regions.length - textCount;
    const isPdf = fastState.sourceKind === 'pdf' && fastState.sourceData !== '';
    const isImage = fastState.sourceKind === 'image' && fastState.sourceData !== '';
    const canSelection = textCount > 0;
    // 只要有框选（任意类型），框选区域模式即视为可用，并默认自动切换过去。
    const availability = { pdf_full: isPdf, image_full: isImage, selection: regions.length > 0 };
    const hints = {
      pdf_full: isPdf ? `${fastState.sourceName || 'PDF'} · ${fastState.pageCount || 1} 页` : '先选择 PDF',
      image_full: isImage ? `${fastState.sourceName || '图片'} · 整张` : '先选择图片',
      selection: canSelection ? `已框选 ${regions.length} 处`
        : (regions.length > 0 ? '需题干文本框' : '先框选区域')
    };
    $$('#fast-recognize-modes .fast-recognize-mode').forEach((label) => {
      const mode = label.dataset.recognizeMode;
      const input = label.querySelector('input[name="fast-recognize-mode"]');
      const unavailable = !availability[mode];
      if (input) {
        input.disabled = fastState.busy || unavailable;
        if (unavailable) input.checked = false;
      }
      label.classList.toggle('is-disabled', fastState.busy || unavailable);
    });
    let current = fastSelectedMode();
    // 只要存在框选，默认切换到「框选区域」；清空框选后再回落到 PDF/图片模式。
    if (regions.length > 0 && current !== 'selection') {
      $$('#fast-recognize-modes input[name="fast-recognize-mode"]').forEach((input) => { input.checked = input.value === 'selection'; });
      current = 'selection';
    }
    if (!current || !availability[current]) {
      const next = ['pdf_full', 'image_full', 'selection'].find((mode) => availability[mode]) ?? '';
      $$('#fast-recognize-modes input[name="fast-recognize-mode"]').forEach((input) => { input.checked = input.value === next; });
      current = next;
    }
    setText('fast-mode-pdf-hint', hints.pdf_full);
    setText('fast-mode-image-hint', hints.image_full);
    setText('fast-mode-selection-hint', hints.selection);
    setText('fast-queue-count', regions.length > 0 ? `${regions.length} 个框选` : '选择识别方式');
    const regionList = $('#fast-region-list');
    if (regionList) {
      regionList.innerHTML = regions.length === 0
        ? '<p class="fineprint">还没有框选。框选区域图片识别需要先在左侧页面拖框：题干文本框送入模型识别，题图 / 选项图框作为本地题图挂接。</p>'
        : regions.map((region) => `<div class="fast-region-row"><span>第 ${region.page + 1} 页 · ${region.type === 'text' ? '题干文本' : region.type === 'option' ? '选项图' : '题图'}</span><select data-fast-region-type="${escapeHtml(region.id)}"><option value="text"${region.type === 'text' ? ' selected' : ''}>题干文本</option><option value="stem"${region.type === 'stem' ? ' selected' : ''}>题图</option><option value="option"${region.type === 'option' ? ' selected' : ''}>选项图</option></select><button type="button" data-fast-region-delete="${escapeHtml(region.id)}">×</button></div>`).join('');
    }
    const status = $('#fast-recognize-status');
    if (status) {
      const notice = fastState.notice;
      if (notice?.text) { status.textContent = notice.text; status.classList.toggle('is-bad', notice.error === true); }
      else if (!fastState.busy) { status.textContent = current === 'pdf_full' ? '已选择：整份 PDF' : current === 'image_full' ? '已选择：整张图片' : current === 'selection' ? '已选择：框选区域' : '先选择 PDF 或图片'; status.classList.remove('is-bad'); }
    }
    fastSyncRecognizeControls();
  }

  function fastRender() {
    fastRenderPages();
    fastRenderQueue();
    if (figReplaceState.open) figReplaceSyncButtons();
  }

  async function fastLoadProviders() {
    const select = $('#fast-model');
    if (!select) return;
    try {
      const result = await apiJson(`${API_V2}/external`);
      const providers = Array.isArray(result.providers) ? result.providers.filter((item) => item.enabled !== false) : [];
      const current = select.value;
      select.innerHTML = providers.length === 0
        ? '<option value="">未配置外部模型（请到设置添加）</option>'
        : `<option value="">选择外部视觉模型</option>${providers.map((provider) => `<option value="${escapeHtml(provider.id)}">${escapeHtml(provider.name || provider.id)} · ${escapeHtml(provider.model || '')}</option>`).join('')}`;
      let saved = '';
      try { saved = localStorage.getItem('physics-bank-v2.fast-intake.model') || ''; } catch { /* ignore */ }
      if (providers.some((provider) => provider.id === saved)) select.value = saved;
      else if (providers.some((provider) => provider.id === current)) select.value = current;
      else if (providers.length > 0) select.value = providers[0].id;
      fastSyncRecognizeControls();
    } catch {
      select.innerHTML = '<option value="">外部模型读取失败</option>';
      fastSyncRecognizeControls();
    }
  }

  /**
   * 当前页进入预览前的统一矫正入口：复用「自动标定 + 切图」同一条 skill 链路
   * （POST /physics-bank/layout/image → layout_probe.py），不另写图像处理实现。
   * 结果按「文档 + 页码」临时缓存：首次显示/切到该页时矫正，切回直接套用缓存。
   */
  async function fastEnsurePageReady(page) {
    if (!page || typeof page.data !== 'string' || page.data === '') return;
    if (page.preparing) { await page.preparing; return; }
    if (page.deskewed) return;
    if (figReplaceState.mode === 'test') { page.deskewed = true; page.deskewFailed = false; return; }
    const frToken = figReplaceToken();
    const key = `${fastState.docKey || 'none'}#${page.index}`;
    const cached = fastState.deskewCache.get(key);
    if (cached) {
      page.data = cached.data;
      page.width = cached.width;
      page.height = cached.height;
      page.rotation = cached.rotation ?? null;
      page.deskewed = true;
      page.deskewFailed = cached.deskewFailed === true;
      return;
    }
    const task = (async () => {
      fastNotice(`正在自动校正第 ${page.index + 1} 页…`);
      let entry;
      try {
        const result = await apiJson(`${API_PREFIX}/layout/image`, { method: 'POST', body: { data: page.data } });
        if (result.ok === true && typeof result.data === 'string') {
          const image = await window.PhysicsCrop.loadImage(result.data);
          entry = { data: result.data, width: image.naturalWidth, height: image.naturalHeight, rotation: result.rotation ?? null };
          fastNotice(result.deskewed ? '页面已自动校正倾斜' : '页面无需倾斜校正');
        } else {
          entry = { data: page.data, width: page.width, height: page.height, rotation: null, deskewFailed: true };
          fastNotice('自动校正失败，使用原图', true);
        }
      } catch (error) {
        entry = { data: page.data, width: page.width, height: page.height, rotation: null, deskewFailed: true };
        fastNotice(`自动校正失败，使用原图：${error?.message ?? error}`, true);
      }
      if (figReplaceStale(frToken)) return; // 换图已关闭：不写还原后的用户 fastState
      page.data = entry.data;
      page.width = entry.width;
      page.height = entry.height;
      page.rotation = entry.rotation;
      page.deskewed = true;
      page.deskewFailed = entry.deskewFailed === true;
      fastState.deskewCache.set(key, entry);
    })();
    page.preparing = task;
    try { await task; } finally { page.preparing = null; }
  }

  /** 兼容旧调用名：矫正统一走 fastEnsurePageReady，渲染交给调用方。 */
  async function fastDeskewPage(page) { await fastEnsurePageReady(page); }

  async function fastLoadPage(index) {
    if (fastState.pageLoading) return;
    if (fastState.pages[index]?.data) {
      fastState.page = index;
      await fastEnsurePageReady(fastState.pages[index]);
      fastRender();
      return;
    }
    if (!fastState.pdfData) return;
    const frToken = figReplaceToken();
    fastState.pageLoading = true;
    fastNotice(`正在读取第 ${index + 1} 页…`);
    try {
      const result = await apiJson(`${API_V2}/tools/pdf-images`, { method: 'POST', body: fastState.pdfToken ? { pdfToken: fastState.pdfToken, dpi: Number($('#fast-dpi')?.value || 200), page: index + 1 } : { name: fastState.sourceName, data: fastState.pdfData, dpi: Number($('#fast-dpi')?.value || 200), page: index + 1 } });
      if (figReplaceStale(frToken)) return;
      if (result.ok !== true || !Array.isArray(result.images) || result.images.length === 0) throw new Error(result.error || 'PDF 单页转图失败');
      const page = {
        data: result.images[0].data,
        index,
        widthCm: Number(result.widthCm) || 15.6,
        heightCm: Number(result.heightCm) || null,
        pageCount: Number(result.pageCount) || fastState.pageCount || 1,
        deskewed: false,
        deskewing: false
      };
      fastState.pages[index] = page;
      fastState.pageCount = page.pageCount;
      fastState.page = index;
      await fastEnsurePageReady(page);
      if (figReplaceStale(frToken)) return;
      figReplaceCaptureOriginal(page);
      fastRender();
    } catch (error) { if (!figReplaceStale(frToken)) fastNotice(`读取第 ${index + 1} 页失败：${error?.message ?? error}`, true); }
    finally { if (!figReplaceStale(frToken)) fastState.pageLoading = false; }
  }

  async function fastImportPdf(file) {
    if (!file) return;
    if (fastState.busy) { fastNotice('识别任务进行中，请先等待完成或取消任务', true); return; }
    const hasRegions = (fastActiveQuestion()?.regions ?? []).length > 0;
    if (hasRegions && !window.confirm('导入新 PDF 会清空当前框选区域与识别结果，继续？')) return;
    const frToken = figReplaceToken();
    fastState.busy = true; fastNotice('正在读取 PDF 首页…'); fastRenderQueue();
    try {
      const data = await readFileData(file);
      if (figReplaceStale(frToken)) return;
      fastState.pdfData = data; fastState.pdfToken = ''; fastState.pageCount = 0; fastState.pages = []; fastState.page = 0;
      fastState.sourceName = file.name; fastState.zoom = 1; fastState.sourceKind = 'pdf'; fastState.sourceData = data;
      fastState.job = null; fastState.notice = null;
      const result = await apiJson(`${API_V2}/tools/pdf-images`, { method: 'POST', body: { name: file.name, data, dpi: Number($('#fast-dpi')?.value || 200), page: 1 } });
      if (figReplaceStale(frToken)) return;
      if (result.ok !== true || !Array.isArray(result.images) || result.images.length === 0) throw new Error(result.error || 'PDF 转图失败');
      fastState.pdfToken = String(result.pdfToken || '');
      fastState.docKey = `pdf:${fastState.pdfToken || file.name}:${Date.now()}`;
      fastState.deskewCache.clear();
      fastState.pageCount = Number(result.pageCount) || 1;
      fastState.pages[0] = {
        data: result.images[0].data,
        index: 0,
        widthCm: Number(result.widthCm) || 15.6,
        heightCm: Number(result.heightCm) || null,
        pageCount: fastState.pageCount,
        deskewed: false,
        deskewing: false
      };
      fastState.questions = []; fastState.activeId = ''; fastEnsureQuestion();
      const firstPage = fastState.pages[0];
      await fastEnsurePageReady(firstPage);
      if (figReplaceStale(frToken)) return;
      figReplaceCaptureOriginal(firstPage);
      // 换图场景：扫描 PDF 常有背景散点，默认自动切到 light 降噪（用户可再手动调档）。
      if (figReplaceState.open && figReplaceState.denoise === 'off') {
        figReplaceState.denoise = 'light';
        const denoiseSelect = $('#fig-replace-denoise');
        if (denoiseSelect) denoiseSelect.value = 'light';
      }
      fastNotice(firstPage.deskewFailed ? `已载入 PDF · 共 ${fastState.pageCount} 页（矫正失败，使用原图）` : `已载入 PDF · 共 ${fastState.pageCount} 页`, firstPage.deskewFailed === true);
    } catch (error) { if (!figReplaceStale(frToken)) fastNotice(`导入失败：${error?.message ?? error}`, true); }
    finally { if (!figReplaceStale(frToken)) { fastState.busy = false; fastRender(); } }
  }

  async function fastImportImage(file) {
    if (!file) return;
    if (fastState.busy) { fastNotice('识别任务进行中，请先等待完成或取消任务', true); return; }
    const hasRegions = (fastActiveQuestion()?.regions ?? []).length > 0;
    if (hasRegions && !window.confirm('导入新图片会清空当前框选区域与识别结果，继续？')) return;
    const frToken = figReplaceToken();
    fastState.busy = true; fastNotice('正在载入图片…'); fastRenderQueue();
    try {
      const data = await readFileData(file);
      if (figReplaceStale(frToken)) return;
      fastState.pdfData = ''; fastState.pdfToken = ''; fastState.pageCount = 1;
      fastState.docKey = `img:${file.name}:${Date.now()}`;
      fastState.deskewCache.clear();
      fastState.pages = [{ data, index: 0, widthCm: 15.6, heightCm: null, pageCount: 1, deskewed: false, deskewing: false }];
      fastState.page = 0; fastState.zoom = 1; fastState.sourceName = file.name;
      fastState.sourceKind = 'image'; fastState.sourceData = data;
      fastState.job = null; fastState.notice = null;
      fastState.questions = []; fastState.activeId = ''; fastEnsureQuestion();
      const firstPage = fastState.pages[0];
      await fastEnsurePageReady(firstPage);
      if (figReplaceStale(frToken)) return;
      figReplaceCaptureOriginal(firstPage);
      fastNotice(firstPage.deskewFailed ? '图片已载入，矫正失败已使用原图' : '图片已载入并完成矫正', firstPage.deskewFailed === true);
    } catch (error) { if (!figReplaceStale(frToken)) fastNotice(`导入失败：${error?.message ?? error}`, true); }
    finally { if (!figReplaceStale(frToken)) { fastState.busy = false; fastRender(); } }
  }

  function fastNotice(text, error = false) {
    fastState.notice = { text: String(text), error: error === true };
    const node = $('#fast-recognize-status');
    if (!node) return;
    node.textContent = fastState.notice.text;
    node.classList.toggle('is-bad', error === true);
  }

  function fastEventBox(event) {
    const image = $('#fast-page-image'); if (!image) return null;
    const rect = image.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = (event.clientX - rect.left) / rect.width * image.naturalWidth;
    const y = (event.clientY - rect.top) / rect.height * image.naturalHeight;
    return { x: Math.max(0, Math.min(image.naturalWidth, x)), y: Math.max(0, Math.min(image.naturalHeight, y)) };
  }

  function fastBeginDraw(event) {
    if (fastState.busy || !fastPageData()) return;
    if (fastState.mode === 'pan') {
      const wrap = $('#fast-stage-wrap');
      fastState.pan = { x: event.clientX, y: event.clientY, left: wrap.scrollLeft, top: wrap.scrollTop };
      fastState.drag = null; fastState.boxDrag = null;
      event.preventDefault();
      return;
    }
    const box = event.target.closest('[data-fast-region]');
    if (box) {
      const holder = fastActiveQuestion();
      const region = holder?.regions.find((entry) => entry.id === box.dataset.fastRegion);
      const start = fastEventBox(event);
      if (region && start) {
        // 先取缩放手柄：统一入口会重建框 DOM，不能再依赖之后已脱离文档的 event.target。
        const handleEl = event.target.closest('[data-fast-handle]');
        const mode = handleEl ? 'resize' : 'move';
        const handle = handleEl?.dataset.fastHandle ?? '';
        // 换图模态：点/拖图上框也走统一选中入口，下方候选框列表同步高亮；
        // 普通整页框选不变（仍由末尾 fastRenderBoxes 刷新图上框）。
        if (figReplaceState.open) figReplaceSetSelection(region.id);
        else fastState.selectedRegionId = region.id;
        fastState.boxDrag = {
          id: region.id, mode, handle, start,
          origin: { x: region.x, y: region.y, w: region.w, h: region.h }
        };
        event.preventDefault();
        event.stopPropagation();
        if (!figReplaceState.open) fastRenderBoxes(); // 换图场景统一入口已渲染，避免重复重建
        return;
      }
    }
    const start = fastEventBox(event); if (!start) return;
    fastState.drag = { start, box: null, region: null };
    event.preventDefault();
  }

  function fastMoveDraw(event) {
    if (fastState.pan) {
      const wrap = $('#fast-stage-wrap');
      const maxLeft = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
      const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
      const nextLeft = fastState.pan.left - (event.clientX - fastState.pan.x);
      const nextTop = fastState.pan.top - (event.clientY - fastState.pan.y);
      wrap.scrollLeft = Math.max(0, Math.min(maxLeft, nextLeft));
      wrap.scrollTop = Math.max(0, Math.min(maxTop, nextTop));
      return;
    }
    const boxDrag = fastState.boxDrag;
    const current = fastEventBox(event);
    if (!current) return;
    if (boxDrag) {
      const holder = fastActiveQuestion();
      const region = holder?.regions.find((entry) => entry.id === boxDrag.id);
      if (!region) return;
      const image = $('#fast-page-image');
      const dx = current.x - boxDrag.start.x;
      const dy = current.y - boxDrag.start.y;
      const o = boxDrag.origin;
      region.autoTrim = null;
      if (boxDrag.mode === 'move') {
        region.x = Math.max(0, Math.min(image.naturalWidth - o.w, o.x + dx));
        region.y = Math.max(0, Math.min(image.naturalHeight - o.h, o.y + dy));
      } else {
        const right = o.x + o.w; const bottom = o.y + o.h;
        if (boxDrag.handle.includes('w')) { region.x = Math.max(0, Math.min(right - 8, o.x + dx)); region.w = right - region.x; }
        if (boxDrag.handle.includes('e')) { region.w = Math.max(8, Math.min(image.naturalWidth - o.x, o.w + dx)); }
        if (boxDrag.handle.includes('n')) { region.y = Math.max(0, Math.min(bottom - 8, o.y + dy)); region.h = bottom - region.y; }
        if (boxDrag.handle.includes('s')) { region.h = Math.max(8, Math.min(image.naturalHeight - o.y, o.h + dy)); }
      }
      fastRenderBoxes();
      return;
    }
    const drag = fastState.drag; if (!drag) return;
    const x = Math.min(drag.start.x, current.x); const y = Math.min(drag.start.y, current.y);
    const w = Math.abs(current.x - drag.start.x); const h = Math.abs(current.y - drag.start.y);
    drag.box = { x, y, w, h };
    let node = $('#fast-overlay [data-fast-draft-box]');
    const image = $('#fast-page-image');
    if (!node) { node = document.createElement('div'); node.dataset.fastDraftBox = '1'; node.className = 'fast-box'; $('#fast-overlay').appendChild(node); }
    node.style.left = `${x / image.naturalWidth * 100}%`; node.style.top = `${y / image.naturalHeight * 100}%`; node.style.width = `${w / image.naturalWidth * 100}%`; node.style.height = `${h / image.naturalHeight * 100}%`;
  }

  function fastEndDraw() {
    if (fastState.pan) { fastState.pan = null; return; }
    if (fastState.boxDrag) { fastState.boxDrag = null; fastSaveQueue(); return; }
    const drag = fastState.drag; fastState.drag = null;
    $('#fast-overlay [data-fast-draft-box]')?.remove();
    if (!drag?.box || drag.box.w < 8 || drag.box.h < 8) return;
    const holder = fastEnsureQuestion();
    // 换图模态内右侧队列被隐藏，新拖的框一律当题图；整页框选按当前框选类型创建。
    const defaultType = figReplaceState.open ? 'stem' : ($('#fast-region-type')?.value || 'text');
    const region = { id: `fr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, type: defaultType, page: fastState.page, ...drag.box };
    holder.regions.push(region);
    fastState.selectedRegionId = region.id;
    fastState.notice = null;
    fastSaveQueue(); fastRender();
    if (region.type !== 'text') void fastAutoTrimAfterTypeChange(region);
  }

  function fastRemoveRegion(id) {
    const holder = fastActiveQuestion(); if (!holder) return;
    holder.regions = holder.regions.filter((region) => region.id !== id);
    if (fastState.selectedRegionId === id) fastState.selectedRegionId = '';
    fastState.notice = null;
    fastSaveQueue(); fastRender();
  }

  function fastUpdateRegionType(id, type) {
    const holder = fastActiveQuestion(); const region = holder?.regions.find((entry) => entry.id === id);
    if (!region) return;
    region.type = type;
    region.autoTrim = null;
    fastState.notice = null;
    fastSaveQueue(); fastRender();
    if (type !== 'text') void fastAutoTrimAfterTypeChange(region);
  }

  async function fastCropRegion(region) {
    const page = fastState.pages[region.page];
    if (!page) throw new Error('选区所在页面已不存在');
    // 内部选区用 w/h，crop.js 的契约是 width/height；不能直接把 region 传进去。
    const data = await window.PhysicsCrop.cropToDataUrl(page.data, {
      x: region.x,
      y: region.y,
      width: region.w,
      height: region.h
    });
    if (typeof data !== 'string' || !data.startsWith('data:image/')) throw new Error('裁剪图生成失败');
    const image = await window.PhysicsCrop.loadImage(data);
    if ((image.naturalWidth || image.width) <= 2 || (image.naturalHeight || image.height) <= 2) {
      throw new Error('裁剪结果为空：选框可能没有覆盖到页面内容');
    }
    return data;
  }

  async function fastAutoTrimRegion(region) {
    if (!region || region.type === 'text') return null;
    const raw = await fastCropRegion(region);
    let data = raw;
    let width = region.w;
    let height = region.h;
    let box = null;
    try {
      const trimmed = await window.PhysicsCrop.trimToDataUrl(raw, { threshold: 30, padding: 1 });
      if (trimmed?.trimmed === true && trimmed.dataUrl) {
        data = trimmed.dataUrl;
        box = trimmed.box;
        width = trimmed.width;
        height = trimmed.height;
        // 同步把页面上的选框缩到真正的内容范围，而不只是换图片。
        if (box) {
          region.x += box.x;
          region.y += box.y;
          region.w = box.width;
          region.h = box.height;
        }
      }
    } catch { /* 裁边失败保留原始裁剪图 */ }
    const result = { data, width, height, box, at: Date.now() };
    region.autoTrim = result;
    return result;
  }

  async function fastAutoTrimAfterTypeChange(region) {
    if (!region || region.type === 'text') { if (region) region.autoTrim = null; fastSaveQueue(); return; }
    fastNotice('正在自动裁边…');
    try {
      const result = await fastAutoTrimRegion(region);
      fastNotice(`题图已自动裁边 · ${result?.width ?? '?'}×${result?.height ?? '?'}`);
      fastSaveQueue(); fastRender();
    } catch (error) {
      fastNotice(`自动裁边失败：${error?.message ?? error}`, true);
    }
  }

  async function clipboardImageFile() {
    if (!navigator.clipboard?.read) throw new Error('当前宿主不支持读取剪贴板');
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = (item.types ?? []).find((entry) => entry.startsWith('image/'));
      if (!type) continue;
      const blob = await item.getType(type);
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
      return new File([blob], `clipboard-${stamp}.png`, { type });
    }
    throw new Error('剪贴板里没有图片');
  }

  async function fastPasteImage() {
    try {
      const file = await clipboardImageFile();
      await fastImportImage(file);
    } catch (error) {
      fastNotice(`读取剪贴板失败：${error?.message ?? error}`, true);
    }
  }

  /** 入口页粘贴图片：读到图片后才切到智能入库卡片；失败留在入口页并 toast。 */
  async function entryPasteImage() {
    let file;
    try {
      file = await clipboardImageFile();
    } catch (error) {
      showToast(error?.message === '剪贴板里没有图片' ? '剪贴板里没有图片' : `读取剪贴板失败：${error?.message ?? error}`);
      return;
    }
    if (state.space === 'manage' && state.smartTab === 'entry') setSmartTab('crop');
    await fastImportImage(file);
  }

  function fastSetZoom(value, event = null) {
    const wrap = $('#fast-stage-wrap');
    const stage = $('#fast-stage');
    if (!wrap || !stage || stage.hidden) return;
    const rect = wrap.getBoundingClientRect();
    const oldWidth = Math.max(1, stage.offsetWidth);
    const oldHeight = Math.max(1, stage.offsetHeight);
    const anchorX = event ? (event.clientX - rect.left + wrap.scrollLeft) / oldWidth : null;
    const anchorY = event ? (event.clientY - rect.top + wrap.scrollTop) / oldHeight : null;
    const next = Math.max(0.25, Math.min(8, Math.round(Number(value) * 100) / 100));
    fastState.zoom = next;
    fastRenderPages();
    if (event && anchorX !== null) {
      const newWidth = Math.max(1, stage.offsetWidth);
      const newHeight = Math.max(1, stage.offsetHeight);
      wrap.scrollLeft = Math.max(0, anchorX * newWidth - (event.clientX - rect.left));
      wrap.scrollTop = Math.max(0, anchorY * newHeight - (event.clientY - rect.top));
    }
  }

  function fastClearRegions() {
    if (fastState.busy) return;
    const holder = fastEnsureQuestion();
    holder.regions = [];
    fastState.selectedRegionId = '';
    fastState.notice = null;
    fastRender();
    fastNotice('已清空全部框选');
  }

  function fastIntakePercent(job) {
    const raw = job && typeof job.progress === 'object' && job.progress !== null ? job.progress.percent : job?.percent ?? job?.progress;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  }

  function fastIntakeStage(job) {
    return String(job?.stage || (job && typeof job.progress === 'object' && job.progress !== null ? job.progress.stage : '') || '处理中');
  }

  function fastApplyIntakeProgress(job) {
    if (!job) return;
    fastState.busy = true;
    fastState.job = { ...(fastState.job || {}), ...job, id: job.id || fastState.job?.id || '' };
    fastNotice(`${fastIntakeStage(job)} · ${fastIntakePercent(job)}%`);
    fastSyncRecognizeControls();
  }

  function fastFinishIntake(job) {
    const count = typeof job?.problemCount === 'number' ? job.problemCount
      : Array.isArray(job?.problems) ? job.problems.length
      : Array.isArray(job?.itemIds) ? job.itemIds.length : 0;
    fastState.busy = false;
    fastState.job = null;
    fastNotice(`识别完成：${count} 题已写入暂存并打开编辑确认框`);
    fastRenderQueue();
    fastSyncRecognizeControls();
    void loadStagingTrack();
    if (job?.batchId) void openStagingBatch(job.batchId);
    showToast(`识别完成：${count} 题已暂存，请编辑确认后入库`);
  }

  function fastFailIntake(job, task) {
    fastState.busy = false;
    fastState.job = null;
    fastNotice(`识别失败：${task?.error || job?.error || '识别任务失败'}`, true);
    fastRenderQueue();
    fastSyncRecognizeControls();
  }

  function fastCancelIntake() {
    fastState.busy = false;
    fastState.job = null;
    fastNotice('识别任务已取消');
    fastRenderQueue();
    fastSyncRecognizeControls();
  }

  /** 恢复/历史任务点「查看结果」：回到智能入库并打开暂存批次编辑确认框。 */
  function fastViewIntakeResult(task) {
    const batchId = task?.context?.batchId || task?.job?.batchId || '';
    navigate('manage', { manageTab: 'smart', smartTab: 'crop' });
    if (batchId) void openStagingBatch(batchId);
    else void loadStagingTrack();
  }

  async function fastSubmitRecognition() {
    if (fastState.busy || JOB.findActive('intake')) return;
    const mode = fastSelectedMode();
    if (!mode) { fastNotice('请选择识别方式', true); return; }
    const providerId = String($('#fast-model')?.value ?? '').trim();
    if (!providerId) { fastNotice('请先选择外部视觉模型', true); return; }
    const solveMissingAnswer = $('#fast-solve-missing')?.checked === true;
    const sourceName = fastState.sourceName || '未命名来源';
    fastState.busy = true;
    fastState.notice = null;
    fastNotice('正在整理输入并创建识别任务…');
    fastRenderQueue();
    try {
      const body = { mode, name: sourceName, sourceName, providerId, solveMissingAnswer, sessionId: SESSION_ID };
      if (mode === 'pdf_full') {
        if (fastState.sourceKind !== 'pdf' || fastState.sourceData === '') throw new Error('请先选择 PDF 文件');
        body.data = fastState.sourceData;
      } else if (mode === 'image_full') {
        if (fastState.sourceKind !== 'image' || fastState.sourceData === '') throw new Error('请先选择图片');
        body.data = fastState.sourceData;
      } else if (mode === 'selection') {
        const regions = fastActiveQuestion()?.regions ?? [];
        const textRegions = regions.filter((region) => region.type === 'text');
        if (textRegions.length === 0) throw new Error('框选区域图片识别至少需要 1 个「题干文本」框选');
        fastNotice('正在裁剪框选区域…'); fastRenderQueue();
        const selectionImages = [];
        for (const [index, region] of textRegions.entries()) {
          const data = await fastCropRegion(region);
          selectionImages.push({ name: `selection-${index + 1}.png`, data });
        }
        const figureRegions = regions.filter((region) => region.type !== 'text');
        const localFigures = [];
        let optionIndex = 0;
        for (const [index, region] of figureRegions.entries()) {
          const data = await fastCropRegion(region);
          const isOption = region.type === 'option';
          const slot = isOption && optionIndex < 4 ? String.fromCharCode(65 + optionIndex) : null;
          if (isOption) optionIndex += 1;
          localFigures.push({ id: `lf-${index + 1}`, role: isOption ? 'option' : 'stem', slot, name: `figure-${index + 1}.png`, data });
        }
        body.selectionImages = selectionImages;
        body.localFigures = localFigures;
      }
      fastNotice('正在提交识别任务（外部模型解析中，可能需要 1–3 分钟）…');
      fastState.busy = true;
      fastRenderQueue();
      const handle = JOB.begin({
        source: 'intake',
        title: `智能识别 · ${sourceName}`,
        kind: 'AI 识别',
        context: { name: sourceName, mode },
        onProgress(job) { fastApplyIntakeProgress(job); },
        onDone(job) { fastFinishIntake(job); },
        onFail(job, task) { fastFailIntake(job, task); },
        onCancelled() { fastCancelIntake(); },
        viewResult(task) { fastViewIntakeResult(task); }
      });
      try {
        const created = await apiJson(`${API_V2}/intake/jobs`, { method: 'POST', body });
        if (created.ok !== true || !created.job?.id) throw new Error(created.message || created.error || '创建识别任务失败');
        fastState.job = created.job;
        handle.attach(created.job);
      } catch (error) {
        handle.fail(error);
        throw error;
      }
    } catch (error) {
      fastState.busy = false;
      fastState.job = null;
      fastNotice(`识别失败：${error?.message ?? error}`, true);
      fastRenderQueue();
      fastSyncRecognizeControls();
    }
  }

  async function fastCancelRecognition() {
    const task = JOB.findActive('intake');
    if (task) {
      await JOB.cancelTask(task);
      if (task.cancelError) fastNotice(`取消失败：${task.cancelError}`, true);
      else if (!task.settled) fastNotice('正在取消识别任务…');
      return;
    }
    const job = fastState.job;
    if (!job?.id) return;
    try {
      await apiJson(`${API_V2}/intake/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' });
      fastNotice('正在取消识别任务…');
    } catch (error) {
      fastNotice(`取消失败：${error?.message ?? error}`, true);
    }
  }

  function renderCardExportPdf(job) {
    const node = $('#export-result'); if (!node) return;
    const partial = job.status === 'partial';
    node.hidden = false; node.className = `export-result${partial ? ' is-error' : ''}`;
    const ids = job.ids || [];
    const count = Number(job.count) || ids.length;
    const requested = Number(job.requested) || ids.length;
    const pages = job.pages ? ` · ${job.pages} 页` : '';
    const idText = ids.length > 20 ? `${ids.slice(0, 12).join('、')} 等 ${ids.length} 题` : ids.join('、');
    const failed = Array.isArray(job.failed) ? job.failed : [];
    const failedHtml = failed.length > 0
      ? `<div>失败 ${failed.length} 题：${escapeHtml(failed.slice(0, 10).map((item) => `${item.id}${item.no ? `（第${item.no}张）` : ''}${item.error ? `：${item.error}` : ''}`).join('；'))}${failed.length > 10 ? ` 等 ${failed.length} 题` : ''}</div>`
      : '';
    node.innerHTML = `<strong>${partial ? `答题卡部分生成（${count}/${requested}）` : '答题卡已生成'}</strong><div>题号：${escapeHtml(idText)}</div><div>${count} 张${pages}${job.error ? ` · ${escapeHtml(job.error)}` : ''}</div>${failedHtml}<div>PDF：${escapeHtml(job.out || '')}</div><button class="btn btn--primary btn--sm" type="button" data-export-card-download="${escapeHtml(job.id)}">${count > 1 ? '下载合并 PDF' : '下载 PDF'}</button>${partial ? '<div class="fineprint">合并 PDF 仅包含成功的题卡；失败题可到「判卷 → 出卡」查看原因并重新出卡。</div>' : ''}`;
    try { node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* ignore */ }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-export-card-download]');
    if (button) void judgeCardDownload(button.dataset.exportCardDownload);
  });

  /** 下载必须在页面内完成：以前用 location.href，宿主返回 JSON 错误时会把整个 SPA 导航走。 */
  async function downloadUrl(url, filename = '') {
    try {
      const response = await fetch(url);
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `下载失败 HTTP ${response.status}`); }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  async function judgeCardDownload(id) {
    try {
      const response = await fetch(`${API_V2}/judge/cards/${encodeURIComponent(id)}/download`);
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `下载失败 HTTP ${response.status}`); }
      const blob = await response.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${id}.pdf`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  function workflowJob() {
    return judgeWorkflowState.jobs.find((job) => job.id === judgeWorkflowState.expandedId)
      || judgeCardsState.jobs.find((job) => job.id === judgeWorkflowState.expandedId)
      || null;
  }

  /**
   * 旧 tab 的兼容入口：不切面板，只把当前批次打开到对应步骤。
   * 隐藏入口：⌥⇧J 显示旧 tab 栏；或 URL 加 ?judge=legacy / #judge-legacy。
   */
  function showJudgeTab(tab) {
    if (tab === 'cards') { collapseJudgeWorkflow(); return; }
    const job = workflowJob() || judgeWorkflowState.jobs[0];
    if (!job) { showToast('先从出卡列表选一个批次'); return; }
    const step = tab === 'keys' ? 1 : tab === 'upload' ? 3 : (tab === 'results' || tab === 'stats') ? 5 : 1;
    void openBatchWorkflow(job, step);
  }

  document.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-judge-tab]');
    if (tab) { showJudgeTab(tab.dataset.judgeTab); return; }
    if (event.target.closest('#judge-cards-refresh') || event.target.closest('#judge-workflow-refresh')) { void judgeCardsLoad(); return; }
    if (event.target.closest('#judge-keys-refresh')) { void judgeKeysLoad(); return; }
    if (event.target.closest('[data-judge-goto-bank]')) { navigate({ space: 'bank' }); return; }
    const page = event.target.closest('[data-card-page]');
    if (page) { judgeCardsState.page = Number(page.dataset.cardPage); void judgeCardsLoad().then(() => scrollListToTop('#judge-cards-list')); return; }
  });

  document.addEventListener('click', (event) => {
    const primary = event.target.closest('[data-workflow-primary]');
    if (primary) {
      const row = primary.closest('[data-workflow-batch]');
      const job = row ? batchJobById(row.dataset.workflowBatch) : null;
      if (job) void openBatchWorkflow(job, Number(primary.dataset.workflowStep) || 1);
      return;
    }
    const expand = event.target.closest('[data-workflow-expand]');
    if (expand) {
      const row = expand.closest('[data-workflow-batch]');
      const job = row ? batchJobById(row.dataset.workflowBatch) : null;
      if (!job) return;
      if (judgeWorkflowState.expandedId === job.id) collapseJudgeWorkflow();
      else void openBatchWorkflow(job, 1);
      return;
    }
    const step = event.target.closest('[data-workflow-step]');
    if (step) {
      const job = workflowJob();
      if (job) void applyWorkflowStep(job, Number(step.dataset.workflowStep));
      return;
    }
    if (event.target.closest('#judge-workflow-collapse')) { collapseJudgeWorkflow(); return; }
    const filter = event.target.closest('[data-judge-filter]');
    if (filter) { judgeWorkflowState.filter = filter.dataset.judgeFilter; renderWorkflow(); return; }
    const resultView = event.target.closest('[data-result-view]');
    if (resultView) { setResultView(resultView.dataset.resultView); return; }
    if (event.target.closest('#judge-workflow-results-refresh')) {
      const key = judgeResultsState.key || workflowJob()?.scanKey || '';
      if (key) void judgeResultsLoad(key);
      return;
    }
    if (event.target.closest('#judge-workflow-results-upload')) {
      const key = judgeResultsState.key || workflowJob()?.scanKey || '';
      if (key) void openUploadKey(key);
      return;
    }
    const row = event.target.closest('[data-workflow-batch]');
    if (row && !event.target.closest('button, summary, details, a, input')) {
      const job = batchJobById(row.dataset.workflowBatch);
      if (!job) return;
      if (judgeWorkflowState.expandedId === job.id) collapseJudgeWorkflow();
      else void openBatchWorkflow(job, 1);
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.matches('#judge-workflow-search')) {
      judgeWorkflowState.search = event.target.value || '';
      renderWorkflow();
    }
  });

  function setLegacyJudgeTabs(show) {
    const legacy = $('#judge-legacy');
    const tabs = $('#judge-tabs');
    if (legacy) legacy.hidden = !show;
    if (tabs) tabs.hidden = !show;
    judgeWorkflowState.legacy = show;
  }

  document.addEventListener('keydown', (event) => {
    if (state.space !== 'judge') return;
    if (event.altKey && event.shiftKey && event.code === 'KeyJ') {
      event.preventDefault();
      setLegacyJudgeTabs(!judgeWorkflowState.legacy);
    }
  });

  $('#judge-workflow-modal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) collapseJudgeWorkflow();
  });
  $('#judge-workflow-modal')?.addEventListener('cancel', (event) => {
    event.preventDefault();
    collapseJudgeWorkflow();
  });
  $('#judge-editor-modal')?.addEventListener('close', () => {
    const frame = $('#judge-editor-frame');
    if (frame) frame.src = 'about:blank';
    judgeKeysState.editor = null;
    renderJudgeBatchBar();
  });

  function mountJudgeWorkflowNodes() {
    const moves = [
      ['#legacy-judge-batch-bar', '#judge-batch-bar'],
      ['#legacy-judge-keys-list', '#judge-keys-list'],
      ['#legacy-judge-upload-batch', '#judge-upload-batch'],
      ['#legacy-judge-upload-empty', '#judge-upload-empty'],
      ['#legacy-judge-upload-work', '#judge-upload-work'],
      ['#legacy-judge-results-summary', '#judge-results-summary'],
      ['#legacy-judge-results-list', '#judge-results-list'],
      ['#legacy-judge-stats-summary', '#judge-stats-summary'],
      ['#legacy-judge-stats-list', '#judge-stats-list']
    ];
    for (const [from, to] of moves) {
      const source = document.querySelector(`#judge-legacy ${from}`);
      const target = document.querySelector(`#judge-workflow ${to}`);
      if (source && target && source !== target) { source.id = to.slice(1); target.replaceWith(source); }
    }
    // 旧工作区已经搬空，只保留隐藏 tab 作为兼容入口。
    document.querySelector('#judge-legacy .judge-workspace')?.remove();
    const empty = $('#judge-upload-empty p');
    if (empty) empty.textContent = '先冻结全部答案基准，再上传答题卡。';
    try {
      const params = new URLSearchParams(location.search);
      if (params.get('judge') === 'legacy' || location.hash === '#judge-legacy') setLegacyJudgeTabs(true);
    } catch { /* ignore */ }
  }

  function judgeEditorModal() { return $('#judge-editor-modal'); }

  function hideJudgeEditor() {
    const editor = judgeKeysState.editor;
    const modal = judgeEditorModal();
    if (editor?.frame) editor.frame.src = 'about:blank';
    if (modal) {
      if (typeof modal.close === 'function' && modal.open) modal.close();
      modal.hidden = true;
    }
    judgeKeysState.editor = null;
    renderJudgeBatchBar();
  }

  function closeJudgeEditor() {
    hideJudgeEditor();
    void apiJson(`${API_V2}/judge/keys/editor/close`, { method: 'POST' }).catch(() => {});
  }

  async function openJudgeEditor(id) {
    if (judgeKeysState.ids.length === 0) { showToast('先双击一条出卡记录，进入它的题卡批次'); return; }
    const target = String(id || '');
    if (!target) return;
    const modal = judgeEditorModal();
    const frame = $('#judge-editor-frame');
    if (!modal || !frame) return;
    if (judgeKeysState.editor?.id === target && modal.open) return;
    try {
      const result = await apiJson(`${API_V2}/judge/keys/editor?ids=${encodeURIComponent(judgeKeysState.ids.join(','))}&open=${encodeURIComponent(target)}`);
      if (result.ok !== true) throw new Error(result.error || '编辑器启动失败');
      // 编辑器是独立模态：放在批次详情里会被列表重绘连带卸载，iframe 反复重载就是白闪的来源。
      frame.src = result.url;
      const meta = $('#judge-editor-modal-meta');
      if (meta) meta.textContent = `${target} · 本批次 ${result.visible.length} 题${result.missing.length > 0 ? ` · 待 AI 解析 ${result.missing.map(escapeHtml).join('、')}` : ''}`;
      modal.hidden = false;
      if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
      judgeKeysState.editor = { id: target, frame, visible: result.visible, missing: result.missing };
      renderJudgeBatchBar();
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  document.addEventListener('click', (event) => {
    const back = event.target.closest('[data-keys-back]');
    if (back) { backToBatches(); return; }
    const batchAction = event.target.closest('[data-batch-action]');
    if (batchAction) {
      const row = batchAction.closest('[data-batch-job]');
      const job = row ? batchById(row.dataset.batchJob) : null;
      if (!job) return;
      const action = batchAction.dataset.batchAction;
      if (action === 'answers') { void openBatchDetail(job); return; }
      if (action === 'review') { void openBatchDetail(job).then(() => openJudgeEditor(job.ids[0])); return; }
      if (action === 'reparse') { void reparseBatch(job); return; }
      if (action === 'freeze') { void freezeBatch(job); return; }
      if (action === 'upload') { void openJudgeUpload(job); return; }
      if (action === 'results') { showJudgeTab('results'); void judgeResultsLoad(job.scanKey); return; }
      return;
    }
    const batchPage = event.target.closest('[data-batch-page]');
    if (batchPage) { judgeBatchesState.page = Number(batchPage.dataset.batchPage); void judgeBatchesLoad().then(() => scrollListToTop('#judge-keys-batches')); return; }

    if (event.target.closest('#judge-upload-runtime')) { void ensureUploadRuntime(); return; }
    if (event.target.closest('#judge-upload-grade')) { void judgeStartGrade(); return; }
    if (event.target.closest('#judge-upload-results')) { showJudgeTab('results'); void judgeResultsLoad(judgeUploadState.key); return; }
    if (event.target.closest('#judge-results-refresh') || event.target.closest('#judge-stats-refresh')) { void judgeResultsLoad(judgeResultsState.key); return; }
    if (event.target.closest('#judge-results-upload')) { if (judgeResultsState.key) void openUploadKey(judgeResultsState.key); return; }
    if (event.target.closest('#judge-upload-pick') || event.target.closest('#judge-upload-reupload')) { $('#judge-upload-file')?.click(); return; }
    if (event.target.closest('#judge-upload-source')) {
      const scan = judgeUploadState.scan;
      if (scan) void downloadUrl(`${API_V2}/judge/scans/${encodeURIComponent(judgeUploadState.key)}/source.pdf`, scan.filename || 'answer.pdf');
      return;
    }
    const view = event.target.closest('[data-upload-view]');
    if (view) {
      judgeUploadState.view = view.dataset.uploadView === 'cells' ? 'cells' : 'pages';
      $$('#judge-upload-tabs [data-upload-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.uploadView === judgeUploadState.view));
      renderUploadViewer();
      return;
    }
    const image = event.target.closest('[data-image-src]');
    if (image) { openImageViewer(image.dataset.imageSrc, image.dataset.imageLabel || ''); return; }
  });

  document.addEventListener('dblclick', (event) => {
    const row = event.target.closest('[data-batch-job]');
    if (!row) return;
    const job = batchById(row.dataset.batchJob);
    if (job) void openBatchDetail(job);
  });

  document.addEventListener('change', (event) => {
    if (event.target.matches('#judge-upload-file')) {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) void uploadJudgePdf(file);
    }
  });

  document.addEventListener('dragover', (event) => {
    const drop = event.target.closest('#judge-upload-drop');
    if (!drop) return;
    event.preventDefault();
    drop.classList.add('is-over');
  });
  document.addEventListener('dragleave', (event) => {
    const drop = event.target.closest('#judge-upload-drop');
    if (drop) drop.classList.remove('is-over');
  });
  document.addEventListener('drop', (event) => {
    const drop = event.target.closest('#judge-upload-drop');
    if (!drop) return;
    event.preventDefault();
    drop.classList.remove('is-over');
    const file = event.dataTransfer?.files?.[0];
    if (file) void uploadJudgePdf(file);
  });

  document.addEventListener('dblclick', (event) => {
    const row = event.target.closest('[data-card-job]'); if (!row) return;
    const job = judgeCardsState.jobs.find((item) => item.id === row.dataset.cardJob); if (!job) return;
    closeJudgeEditor();
    navigate('judge');
    // 关键：必须进入批次详情（隐藏批次列表、显示题目行），否则用户只看到
    // “还没有出卡批次”，连 AI解析 按钮都找不到。
    void openBatchDetail(job);
  });

  const judgeCardsState = { page: 1, pageSize: 10, jobs: [] };
  const judgeWorkflowState = {
    jobs: [], keys: {}, scans: {}, filter: 'all', search: '',
    expandedId: '', step: 1, loading: false, legacy: false
  };
  const judgeKeysState = { ids: [], rows: [], editor: null, answers: new Set(), batch: { busy: false, done: 0, total: 0, failed: 0, workers: 2 } };
  function batchJobById(id) {
    return judgeWorkflowState.jobs.find((job) => job.id === id)
      || judgeCardsState.jobs.find((job) => job.id === id)
      || null;
  }

  function batchInfo(job) {
    const rows = judgeWorkflowState.keys[job.id] || [];
    const total = rows.length || Number(job.keys?.total || (job.ids || []).length);
    const frozen = rows.length ? rows.filter((row) => row.frozen).length : Number(job.keys?.frozenCount || 0);
    const solutions = rows.filter((row) => row.solution).length;
    const drafts = rows.filter((row) => row.draft).length;
    const scan = job.scanKey ? judgeWorkflowState.scans[job.scanKey] || null : null;
    const scanReady = Boolean(scan && scan.status === 'done' && Number(scan.cards || 0) > 0);
    const graded = Boolean(scan?.graded);
    return { rows, total, frozen, solutions, drafts, scan, scanReady, graded, complete: total > 0 && frozen === total };
  }

  function batchPrimary(job, info) {
    if (job.status === 'failed') return { label: '查看错误', step: 1 };
    if (job.status === 'cancelled') return { label: '已取消', step: 1, disabled: true };
    if (job.status === 'running' || job.status === 'queued') return { label: '生成中…', step: 1, disabled: true };
    // 基准全冻后，即使 solution 缺（例如手工冻结）也优先进入上传；
    // 上传的门槛本来就是冻结基准，不是“生成过解析”。
    if (info.complete) {
      if (!info.scanReady) return { label: info.scan ? '继续检测答题卡' : '上传答题卡', step: 3 };
      if (!info.graded) return { label: '开始判分', step: 4 };
      return { label: '查看结果', step: 5 };
    }
    if (info.solutions < info.total) return { label: info.solutions === 0 ? '开始 AI解析' : `继续 AI解析 ${info.solutions}/${info.total}`, step: 1 };
    if (info.frozen < info.total) return { label: `冻结剩余 ${info.total - info.frozen} 题`, step: 2 };
    return { label: '查看结果', step: 5 };
  }

  function workflowStatusText(job) {
    if (job.status === 'failed') return '出卡失败';
    if (job.status === 'cancelled') return '已取消';
    if (job.status === 'running' || job.status === 'queued') return '生成中';
    if (job.status === 'partial') return '部分完成';
    return '已完成';
  }

  function renderWorkflow() {
    const list = $('#judge-cards-list'); if (!list) return;
    const jobs = judgeWorkflowState.jobs.filter((job) => {
      const info = batchInfo(job);
      if (judgeWorkflowState.filter === 'active') return !info.graded;
      if (judgeWorkflowState.filter === 'upload') return info.complete && !info.scanReady;
      if (judgeWorkflowState.filter === 'grade') return info.scanReady && !info.graded;
      if (judgeWorkflowState.filter === 'done') return info.graded;
      if (judgeWorkflowState.filter === 'error') return job.status === 'failed' || info.scan?.status === 'failed';
      return true;
    }).filter((job) => {
      const needle = judgeWorkflowState.search.trim();
      if (needle === '') return true;
      return `${job.id} ${job.title || ''} ${(job.ids || []).join(' ')}`.includes(needle);
    });
    const count = $('#judge-workflow-count');
    if (count) count.textContent = `批次 ${judgeWorkflowState.jobs.length}${jobs.length === judgeWorkflowState.jobs.length ? '' : ` · 筛选 ${jobs.length}`}`;
    $$('#judge-workflow-filters [data-judge-filter]').forEach((button) => button.classList.toggle('is-active', button.dataset.judgeFilter === judgeWorkflowState.filter));
    list.innerHTML = jobs.length > 0 ? jobs.map((job) => renderWorkflowRow(job)).join('') : `<div class="judge-empty"><strong>${judgeWorkflowState.jobs.length === 0 ? '还没有出卡批次' : '没有符合条件的批次'}</strong><p>${judgeWorkflowState.jobs.length === 0 ? '在题库勾选题目，打开“导出”，选择“答题卡（PDF）”。' : '换个筛选或清空搜索。'}</p></div>`;
  }

  function renderWorkflowRow(job) {
    const info = batchInfo(job);
    const primary = batchPrimary(job, info);
    const expanded = judgeWorkflowState.expandedId === job.id;
    const scanText = !info.scan ? '未上传' : info.scan.status === 'failed' ? '检测失败' : info.graded ? '已判分' : info.scanReady ? '已检测' : '检测中';
    const chips = [
      `解析 ${info.solutions}/${info.total}`,
      `基准 ${info.frozen}/${info.total}`,
      `答题卡 ${scanText}`,
      `判分 ${info.graded ? '已完成' : info.scanReady ? '待判分' : '未开始'}`
    ];
    return `<article class="judge-batch-row${expanded ? ' is-expanded' : ''}" data-card-job="${escapeHtml(job.id)}" data-workflow-batch="${escapeHtml(job.id)}">
      <div class="judge-batch-main">
        <div class="judge-batch-title"><strong>${escapeHtml(job.title || job.id)}</strong><span class="judge-status ${job.status === 'failed' ? 'judge-status--failed' : job.status === 'done' ? 'judge-status--done' : 'judge-status--warn'}">${workflowStatusText(job)}</span>${info.complete ? '<span class="judge-status judge-status--done">基准已全冻</span>' : ''}${info.graded ? '<span class="judge-status judge-status--done">已判分</span>' : ''}</div>
        <div class="judge-batch-ids">${escapeHtml((job.ids || []).join(' · '))}</div>
        <div class="judge-batch-meta">${new Date(job.createdAt || Date.now()).toLocaleString()}${job.count ? ` · ${job.count} 题${job.status === 'partial' ? `/${job.requested || (job.ids || []).length}` : ''}` : ''}${job.pages ? ` · ${job.pages} 页` : ''}</div>
      </div>
      <div class="judge-batch-flow">
        <div class="judge-batch-chips">${chips.map((text) => `<span>${escapeHtml(text)}</span>`).join('')}</div>
        <div class="judge-batch-actions">
          <button class="btn btn--primary btn--sm" type="button" data-workflow-primary data-workflow-step="${primary.step}"${primary.disabled ? ' disabled' : ''}>${escapeHtml(primary.label)}</button>
          <button class="btn btn--ghost btn--sm" type="button" data-workflow-expand>${expanded ? '收起' : '展开'}</button>
          <details class="judge-batch-more"><summary aria-label="更多">⋯</summary><div><button type="button" data-card-action="view">查看批次信息</button>${['running', 'queued'].includes(job.status) ? '<button type="button" data-card-action="cancel">取消生成</button>' : ''}<button type="button" data-card-action="download"${['done', 'partial'].includes(job.status) ? '' : ' disabled'}>下载 PDF</button><button type="button" data-card-action="delete">删除</button></div></details>
        </div>
      </div>
      <div class="judge-card-detail" hidden>任务：${escapeHtml(job.id)}<br>目录：${escapeHtml(job.out || '')}${job.error ? `<br>错误：${escapeHtml(job.error)}` : ''}</div>
    </article>`;
  }

  function judgeStepDefs(job, info) {
    return [
      { step: 1, label: 'AI解析', hint: `${info.solutions}/${info.total}`, reachable: true },
      { step: 2, label: '冻结基准', hint: `${info.frozen}/${info.total}`, reachable: info.solutions > 0 || info.drafts > 0 },
      { step: 3, label: '答题卡', hint: info.scan ? (info.scanReady ? '已检测' : '检测中') : '未上传', reachable: info.complete },
      { step: 4, label: '判分', hint: info.graded ? '已完成' : info.scanReady ? '待判分' : '未开始', reachable: info.scanReady },
      { step: 5, label: '结果', hint: info.graded ? '可查看' : '未生成', reachable: info.graded }
    ];
  }

  function renderWorkflowRail(job) {
    const rail = $('#judge-step-rail'); if (!rail || !job) return;
    const info = batchInfo(job);
    const current = judgeWorkflowState.step;
    const reason = { 2: '先完成至少一道题的 AI解析', 3: '全部题目冻结基准后才能上传答题卡', 4: '先上传并检测答题卡', 5: '完成判分后才能看结果' };
    rail.innerHTML = judgeStepDefs(job, info).map((def) => {
      const done = (def.step === 1 && info.solutions === info.total && info.total > 0)
        || (def.step === 2 && info.complete)
        || (def.step === 3 && info.scanReady)
        || (def.step === 4 && info.graded)
        || (def.step === 5 && info.graded);
      const classes = ['judge-step', done ? 'is-done' : '', def.step === current ? 'is-current' : '', !def.reachable ? 'is-locked' : ''].filter(Boolean).join(' ');
      return `<button class="${classes}" type="button" data-workflow-step="${def.step}"${def.reachable ? '' : ` disabled title="${escapeHtml(reason[def.step] || '')}"`}><b>${done ? '✓' : def.step}</b><span>${def.label}</span><em>${escapeHtml(def.hint)}</em></button>`;
    }).join('');
  }

  function setResultView(view) {
    $$('[data-result-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.resultView === view));
    $$('[data-result-pane]').forEach((pane) => { pane.hidden = pane.dataset.resultPane !== view; });
  }

  async function applyWorkflowStep(job, step) {
    if (!job) return;
    const info = batchInfo(job);
    const def = judgeStepDefs(job, info).find((entry) => entry.step === step);
    if (def && !def.reachable) { showToast(def.step === 2 ? '先完成至少一道题的 AI解析' : def.step === 3 ? '全部题目冻结基准后才能上传答题卡' : def.step === 4 ? '先上传并检测答题卡' : '完成判分后才能看结果'); return; }
    judgeWorkflowState.step = step;
    $$('[data-workflow-panel]').forEach((panel) => { panel.hidden = panel.dataset.workflowPanel !== (step <= 2 ? 'parse' : step <= 4 ? 'upload' : 'results'); });
    renderWorkflowRail(job);
    if (step <= 2) {
      const hint = $('#judge-parse-hint');
      if (hint) hint.innerHTML = step === 1
        ? '① 逐题 AI解析；全部解析后进入冻结。'
        : '② 逐题冻结并回填；<b>全部题目冻结后</b>才能上传答题卡。';
      await judgeKeysLoad();
      const section = $('[data-workflow-panel="parse"]');
      if (section) section.classList.toggle('is-freeze-step', step === 2);
    } else if (step <= 4) {
      const hint = $('#judge-upload-hint');
      if (hint) hint.innerHTML = step === 3
        ? '③ 上传扫描/拍照合成的 PDF；检测在本机完成。'
        : '④ 确认答题卡后开始判分；判分会逐份调用模型。';
      openJudgeUpload(job);
      const section = $('[data-workflow-panel="upload"]');
      if (section) section.classList.toggle('is-grade-step', step === 4);
      if (step === 4) window.setTimeout(() => $('#judge-upload-grade')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
    } else {
      setResultView('students');
      if (job.scanKey) await judgeResultsLoad(job.scanKey);
    }
    const host = $('#judge-step-host');
    if (host) host.scrollTop = 0;
  }

  function judgeWorkflowModal() { return $('#judge-workflow-modal'); }

  function showJudgeWorkflowModal() {
    const modal = judgeWorkflowModal();
    const detail = $('#judge-workflow-detail');
    if (!modal) return;
    modal.hidden = false;
    if (detail) detail.hidden = false;
    if (typeof modal.showModal === 'function' && !modal.open) modal.showModal();
    else modal.setAttribute('open', '');
    const host = $('#judge-step-host');
    if (host) host.scrollTop = 0;
  }

  function closeJudgeWorkflowModal() {
    const modal = judgeWorkflowModal();
    const detail = $('#judge-workflow-detail');
    if (modal?.open && typeof modal.close === 'function') {
      try { modal.close(); } catch { /* ignore */ }
    }
    if (modal) { modal.removeAttribute('open'); modal.hidden = true; }
    if (detail) detail.hidden = true;
  }

  async function openBatchWorkflow(job, step = 1) {
    if (!job) return;
    const switched = judgeWorkflowState.expandedId !== job.id;
    judgeWorkflowState.expandedId = job.id;
    judgeKeysState.ids = Array.isArray(job.ids) ? job.ids : [];
    if (switched) {
      closeJudgeEditor();
      judgeKeysState.answers.clear();
      if (!judgeKeysState.batch.busy) judgeKeysState.batch = { busy: false, done: 0, total: 0, failed: 0, workers: 2 };
    }
    const title = $('#judge-workflow-detail-title'); if (title) title.textContent = `${job.title || job.id} · ${judgeKeysState.ids.length} 题`;
    const meta = $('#judge-workflow-detail-meta'); if (meta) meta.textContent = `${(job.ids || []).join(' · ')} · ${new Date(job.createdAt || Date.now()).toLocaleString()}`;
    renderWorkflow();
    showJudgeWorkflowModal();
    const host = $('#judge-step-host'); if (host) host.scrollTop = 0;
    await applyWorkflowStep(job, step);
  }

  function collapseJudgeWorkflow() {
    judgeWorkflowState.expandedId = '';
    judgeWorkflowState.step = 1;
    judgeKeysState.ids = [];
    closeJudgeEditor();
    closeJudgeWorkflowModal();
    renderWorkflow();
  }

  async function judgeCardsLoad() {
    if (judgeWorkflowState.loading) return;
    judgeWorkflowState.loading = true;
    const list = $('#judge-cards-list');
    try {
      const data = await apiJson(`${API_V2}/judge/cards`);
      const jobs = Array.isArray(data.jobs) ? data.jobs.slice() : [];
      jobs.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
      judgeCardsState.jobs = jobs;
      judgeWorkflowState.jobs = jobs;
      // 批次列表的 keys 统计合并成一次（或按 200 题分批）请求，避免逐批次 N+1（评审 P2-11）。
      const allIds = [...new Set(jobs.flatMap((job) => Array.isArray(job.ids) ? job.ids : []).map(String).filter(Boolean))];
      const rowById = new Map();
      for (let index = 0; index < allIds.length; index += 200) {
        const chunk = allIds.slice(index, index + 200);
        try {
          const keys = await apiJson(`${API_V2}/judge/keys?ids=${encodeURIComponent(chunk.join(','))}`);
          for (const row of Array.isArray(keys.keys) ? keys.keys : []) if (row?.id) rowById.set(String(row.id), row);
        } catch { /* 读取失败时该批按空 rows 处理，用列表汇总字段兜底 */ }
      }
      for (const job of jobs) {
        const ids = Array.isArray(job.ids) ? job.ids : [];
        judgeWorkflowState.keys[job.id] = ids.map((id) => rowById.get(String(id))).filter(Boolean);
      }
      const scanKeys = [...new Set(jobs.map((job) => job.scanKey).filter(Boolean))];
      if (scanKeys.length > 0) {
        try {
          const scans = await apiJson(`${API_V2}/judge/scans?keys=${encodeURIComponent(scanKeys.join(','))}`);
          judgeWorkflowState.scans = scans.scans || {};
        } catch { judgeWorkflowState.scans = {}; }
      } else {
        judgeWorkflowState.scans = {};
      }
      if (judgeWorkflowState.expandedId && !batchJobById(judgeWorkflowState.expandedId)) collapseJudgeWorkflow();
      renderWorkflow();
      if (judgeWorkflowState.expandedId) {
        const job = batchJobById(judgeWorkflowState.expandedId);
        if (job) renderWorkflowRail(job);
      }
    } catch (error) {
      if (list) list.innerHTML = `<p class="bank-error">${escapeHtml(error?.message ?? error)}</p>`;
    } finally {
      judgeWorkflowState.loading = false;
    }
  }

  /* ------------------------- 答案基准：批次列表 ------------------------- */

  const judgeBatchesState = { page: 1, pageSize: 10, jobs: [], scans: {}, busy: false };
  const judgeUploadState = { ids: [], key: '', scan: null, manifest: null, view: 'pages', timer: 0 };

  function scanTextOf(scan) {
    if (!scan) return '未上传答题卡';
    if (scan.status === 'running') return '答题卡检测中…';
    if (scan.status === 'failed') return '答题卡检测失败';
    const pages = scan.pages ?? '—';
    const cards = scan.cards ?? '—';
    const students = scan.students ?? 0;
    return `答题卡 ${pages} 页 · ${cards} 卡 · ${students} 名学生${scan.graded ? ' · 已判分' : ''}`;
  }

  function renderJudgeBatchRow(job) {
    const keys = job.keys || {};
    const scan = judgeBatchesState.scans[job.scanKey] || null;
    const scanCls = scan ? (scan.status === 'failed' ? 'judge-status--failed' : scan.graded ? 'judge-status--done' : '') : '';
    const total = Number(keys.total || 0);
    const frozen = Number(keys.frozenCount || 0);
    const complete = total > 0 && frozen === total;
    const keyCls = complete ? 'judge-status--done' : frozen > 0 ? 'judge-status--warn' : '';
    const keyText = complete
      ? `基准 ${frozen}/${total} 已锁定`
      : frozen > 0 ? `基准 ${frozen}/${total} · 部分锁定` : `基准 0/${total} · 未解析`;
    return `<article class="judge-card-row" data-batch-job="${escapeHtml(job.id)}">
      <div class="judge-card-main">
        <div class="judge-card-title"><strong>${escapeHtml(job.title || job.id)}</strong><span class="judge-status ${keyCls}">${keyText}</span><span class="judge-status ${scanCls}">${escapeHtml(scanTextOf(scan))}</span></div>
        <small>${escapeHtml((job.ids || []).join(' · '))}</small>
        <small>${new Date(job.createdAt || Date.now()).toLocaleString()}${job.count ? ` · ${job.count} 题${job.status === 'partial' ? `/${job.requested || (job.ids || []).length}` : ''}` : ''}${job.pages ? ` · 出卡 ${job.pages} 页` : ''}${job.candidates ? ` · 匹配 ${job.candidates} 题${job.limit ? `，本批前 ${job.limit} 题` : ''}` : ''}</small>
      </div>
      <div class="judge-card-actions">
        <button class="btn btn--ghost btn--sm" type="button" data-batch-action="answers">查看答案</button>
        <button class="btn btn--ghost btn--sm" type="button" data-batch-action="review">逐行复核</button>
        <button class="btn btn--ghost btn--sm" type="button" data-batch-action="reparse">重新解析</button>
        <button class="btn btn--ghost btn--sm" type="button" data-batch-action="freeze">冻结并回填</button>
        ${scan?.graded ? '<button class="btn btn--ghost btn--sm" type="button" data-batch-action="results">查看结果</button>' : ''}
        <button class="btn btn--primary btn--sm" type="button" data-batch-action="upload">上传答题卡</button>
      </div>
    </article>`;
  }

  async function judgeBatchesLoad() {
    const list = $('#judge-keys-batches'); if (!list) return;
    try {
      const data = await apiJson(`${API_V2}/judge/cards`);
      // 未解析 / 部分冻结的批次也要有入口：它们正是需要点「查看答案」做 AI解析 的。
      const jobs = (Array.isArray(data.jobs) ? data.jobs : []).filter((job) => Number(job.keys?.total || 0) > 0);
      judgeBatchesState.jobs = jobs;
      const keys = [...new Set(jobs.map((job) => job.scanKey).filter(Boolean))];
      let scans = {};
      if (keys.length > 0) {
        const result = await apiJson(`${API_V2}/judge/scans?keys=${encodeURIComponent(keys.join(','))}`);
        scans = result.scans || {};
      }
      judgeBatchesState.scans = scans;
      const pages = Math.max(1, Math.ceil(jobs.length / judgeBatchesState.pageSize));
      judgeBatchesState.page = Math.max(1, Math.min(pages, judgeBatchesState.page));
      const visible = jobs.slice((judgeBatchesState.page - 1) * judgeBatchesState.pageSize, judgeBatchesState.page * judgeBatchesState.pageSize);
      list.innerHTML = visible.length > 0
        ? visible.map(renderJudgeBatchRow).join('')
        : '<div class="judge-empty"><strong>还没有出卡批次</strong><p>先在题库出卡；双击批次可进入逐题 AI解析 / 冻结。</p></div>';
      const pager = $('#judge-keys-pager');
      if (pager) pager.innerHTML = jobs.length > judgeBatchesState.pageSize
        ? `<button class="btn btn--ghost btn--sm" type="button" data-batch-page="${judgeBatchesState.page - 1}"${judgeBatchesState.page <= 1 ? ' disabled' : ''}>‹ 上一页</button><span>第 ${judgeBatchesState.page}/${pages} 页 · 共 ${jobs.length} 个批次</span><button class="btn btn--ghost btn--sm" type="button" data-batch-page="${judgeBatchesState.page + 1}"${judgeBatchesState.page >= pages ? ' disabled' : ''}>下一页 ›</button>`
        : '';
    } catch (error) {
      list.innerHTML = `<p class="bank-error">${escapeHtml(error?.message ?? error)}</p>`;
    }
  }

  function batchById(id) {
    return judgeBatchesState.jobs.find((job) => job.id === id)
      || judgeCardsState.jobs.find((job) => job.id === id)
      || null;
  }

  async function openBatchDetail(job) {
    if (!job) return;
    judgeKeysState.ids = Array.isArray(job.ids) ? job.ids : [];
    const batches = $('#judge-keys-batches'); if (batches) batches.hidden = true;
    const pager = $('#judge-keys-pager'); if (pager) pager.hidden = true;
    const detail = $('#judge-keys-detail'); if (detail) detail.hidden = false;
    const title = $('#judge-detail-title'); if (title) title.textContent = `${job.title || job.id} · ${judgeKeysState.ids.length} 题`;
    showJudgeTab('keys');
    renderJudgeBatchBar();
    await judgeKeysLoad();
  }

  function backToBatches() {
    hideJudgeEditor();
    judgeKeysState.ids = [];
    const detail = $('#judge-keys-detail'); if (detail) detail.hidden = true;
    const batches = $('#judge-keys-batches'); if (batches) batches.hidden = false;
    const pager = $('#judge-keys-pager'); if (pager) pager.hidden = false;
    void judgeBatchesLoad();
  }

  /** 判卷页已退役出主导航；「查看结果」仍尽量切回判卷视图并刷新，避免功能失效。 */
  function judgeOpenSpaceBestEffort() {
    try {
      const next = 'judge';
      state.space = next;
      $$('.view').forEach((view) => { view.hidden = view.dataset.view !== next; });
      $$('.nav-item[data-space]').forEach((item) => {
        const active = item.dataset.space === next;
        item.classList.toggle('is-active', active);
        if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
      });
      const crumb = $('#crumb');
      if (crumb && SPACES[next]) crumb.textContent = SPACES[next];
      try { closeDrawer({ silent: true }); closeStagingDrawer(); } catch { /* ignore */ }
      void judgeCardsLoad();
      return true;
    } catch { return false; }
  }

  function judgeViewKeySolveResult(task) {
    const bankId = task?.context?.bankId || task?.job?.bankId || '';
    judgeOpenSpaceBestEffort();
    if (bankId && !judgeKeysState.ids.includes(bankId)) judgeKeysState.ids = [...judgeKeysState.ids, bankId];
    if (judgeKeysState.ids.length > 0) void judgeKeysLoad();
  }

  /**
   * 判卷单题 AI 解析统一入口（进度交给全局 tracker：弹窗 / 悬浮条 / 刷新恢复）。
   * options: { group, groupTitle, groupTotal, groupKind, groupViewResult, noCache, toastOnDone, alertOnFail, onProgress, onSettle }
   */
  function judgeStartKeySolveTracked(id, options = {}) {
    return JOB.begin({
      source: 'judge-key',
      title: options.title || id,
      kind: 'AI 解析',
      context: { bankId: id, name: id },
      group: options.group || '',
      groupTitle: options.groupTitle || '',
      groupTotal: options.groupTotal || 0,
      groupKind: options.groupKind || '',
      ...(options.groupViewResult ? { groupViewResult: options.groupViewResult } : {}),
      onProgress(job) {
        judgeUpdateSolveProgress(id, job);
        options.onProgress?.(job);
      },
      onDone(job) {
        options.onSettle?.(job, 'done');
        if (options.toastOnDone) {
          const stats = job?.stats || {};
          const warn = stats.warn ? ` · ${stats.warn}` : '';
          showToast(`AI 解析完成：${stats.subs ?? '?'} 问 / ${stats.lines ?? '?'} 行 / ${stats.points ?? '?'} 个得分点${warn}`);
        }
      },
      onFail(job, task) {
        options.onSettle?.(job || { id: task.id, status: 'failed', error: task.error }, 'failed', task);
        if (options.alertOnFail) window.alert(task?.error || job?.error || `${id} 解析失败`);
      },
      onCancelled(job, task) {
        options.onSettle?.(job || { id: task.id, status: 'cancelled' }, 'cancelled', task);
      },
      viewResult(task) { judgeViewKeySolveResult(task); }
    });
  }

  /** 批量 AI 解析编排：按并发 worker 逐个提交，进度合并为一个汇总弹窗（group）。 */
  async function judgeRunKeySolveBatch(ids, options = {}) {
    const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
    if (list.length === 0) return { total: 0, done: 0, failed: 0, cancelled: 0, cancelledFlag: false };
    const total = list.length;
    const workers = Math.max(1, Math.min(Number(options.workers) || 2, total));
    const groupId = options.groupId || `judge-keys-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const groupTitle = options.groupTitle || `批量解析答案 · ${total} 题`;
    const groupViewResult = () => { judgeOpenSpaceBestEffort(); if (judgeKeysState.ids.length > 0) void judgeKeysLoad(); };
    const counters = { done: 0, failed: 0, cancelled: 0 };
    let cancelledFlag = false;
    const syncCounters = () => {
      if (!options.trackBatchState) return;
      judgeKeysState.batch.done = counters.done;
      judgeKeysState.batch.failed = counters.failed;
      syncJudgeBatchActions();
    };
    let cursor = 0;
    const worker = async () => {
      while (true) {
        if (cancelledFlag || JOB.groupCanceled(groupId)) { cancelledFlag = true; return; }
        const index = cursor;
        cursor += 1;
        if (index >= total) return;
        const id = list[index];
        const handle = judgeStartKeySolveTracked(id, {
          group: groupId,
          groupTitle,
          groupTotal: total,
          groupKind: options.groupKind || 'AI 解析',
          groupViewResult,
          onSettle(job, status) {
            counters.done += 1;
            if (status === 'failed') {
              counters.failed += 1;
              if (options.notifyEach) showToast(`${id} 解析失败：${job?.error || '解析失败'}`);
            } else if (status === 'cancelled') {
              counters.cancelled += 1;
            }
            syncCounters();
          }
        });
        try {
          const created = await apiJson(`${API_V2}/judge/keys/${encodeURIComponent(id)}/solve`, { method: 'POST', body: { noCache: options.noCache === true } });
          if (created.ok !== true || !created.task) throw new Error(created.error || '创建解析任务失败');
          handle.attach(created.task);
          await handle.promise;
        } catch (error) {
          handle.fail(error);
          await handle.promise;
        }
        if (JOB.groupCanceled(groupId)) { cancelledFlag = true; return; }
      }
    };
    try {
      await Promise.all(Array.from({ length: workers }, () => worker()));
    } finally {
      if (JOB.groupCanceled(groupId)) {
        cancelledFlag = true;
        JOB.finishGroup(groupId, { cancelled: true, note: '已取消' });
      }
    }
    return { total, done: counters.done, failed: counters.failed, cancelled: counters.cancelled, cancelledFlag };
  }

  async function reparseBatch(job) {
    if (judgeBatchesState.busy) { showToast('已有批次操作在执行，请稍候'); return; }
    if (!window.confirm(`重新解析这 ${job.ids.length} 道题的 AI 解析？会覆盖现有草稿，已冻结的基准不会变。`)) return;
    judgeBatchesState.busy = true;
    try {
      const summary = await judgeRunKeySolveBatch(job.ids, { workers: 1, groupTitle: `重新解析 · ${job.ids.length} 题`, groupKind: 'AI 解析' });
      if (summary.cancelledFlag) showToast('已取消批量重新解析');
      else if (summary.failed > 0) showToast(`本批完成 ${summary.total - summary.failed}/${summary.total} 题，失败 ${summary.failed} 题`);
      else showToast(`本批 ${summary.total} 题已全部重新解析`);
    } finally {
      judgeBatchesState.busy = false;
      void judgeCardsLoad();
      if (judgeWorkflowState.expandedId) void judgeKeysLoad();
    }
  }

  async function freezeBatch(job) {
    if (judgeBatchesState.busy) { showToast('已有批次操作在执行，请稍候'); return; }
    judgeBatchesState.busy = true;
    let saved = '';
    try { saved = localStorage.getItem('physics-bank-v2.freeze-by') || ''; } catch { /* ignore */ }
    const by = await askText({
      title: `冻结并回填 · 本批 ${job.ids.length} 题`,
      hint: '逐题写 answer_key 并把 AI 答案/解析回填到题库；已冻结的会保持版本递增。',
      value: saved,
      placeholder: '署名，例如：王老师',
      okText: '全部冻结并回填'
    });
    if (by === null) { judgeBatchesState.busy = false; return; }
    if (by === '') { judgeBatchesState.busy = false; window.alert('署名不能为空'); return; }
    try { localStorage.setItem('physics-bank-v2.freeze-by', by); } catch { /* ignore */ }
    for (let index = 0; index < job.ids.length; index += 1) {
      const id = job.ids[index];
      showToast(`冻结并回填 ${index + 1}/${job.ids.length}：${id}`);
      const result = await apiJson(`${API_V2}/judge/keys/${encodeURIComponent(id)}/freeze`, { method: 'POST', body: { by } });
      if (result.ok !== true) { window.alert(`${id}：${result.error || '冻结失败'}`); return; }
    }
    judgeBatchesState.busy = false;
    showToast(`本批 ${job.ids.length} 题已冻结并回填`);
    void judgeCardsLoad();
    if (judgeWorkflowState.expandedId) void judgeKeysLoad();
  }

  /* --------------------------- 上传答题卡 --------------------------- */

  function stopUploadPoll() { if (judgeUploadState.timer) { window.clearInterval(judgeUploadState.timer); judgeUploadState.timer = 0; } }

  function renderUploadStatus(extra = '') {
    const box = $('#judge-upload-status'); if (!box) return;
    const scan = judgeUploadState.scan;
    box.className = 'judge-upload-status';
    if (extra !== '') { box.textContent = extra; return; }
    if (!scan) { box.textContent = '还没有上传答题卡。'; return; }
    if (scan.status === 'running') { box.textContent = `检测中… 已用 ${Math.max(1, Math.round((Date.now() - new Date(scan.uploadedAt || Date.now()).getTime()) / 1000))} 秒\n${(scan.log || '').split('\n').slice(-6).join('\n')}`; return; }
    if (scan.status === 'failed') { box.className = 'judge-upload-status is-error'; box.textContent = `检测失败：${scan.error || '未知错误'}\n${(scan.log || '').split('\n').slice(-8).join('\n')}`; return; }
    box.className = 'judge-upload-status is-done';
    const warnings = scan.warnings ? ` · ${scan.warnings} 页有警告` : '';
    box.textContent = `检测完成：${scan.pages ?? '—'} 页 / ${scan.ok ?? '—'} 页通过 · ${scan.cards ?? '—'} 张卡 · ${scan.students ?? 0} 名学生${warnings}\n文件：${scan.filename || ''}（${Math.round((scan.size || 0) / 1024)} KB）`;
  }

  function uploadImageUrl(kind, name) {
    return `${API_V2}/judge/scans/${encodeURIComponent(judgeUploadState.key)}/${kind}/${encodeURIComponent(name)}`;
  }

  function openImageViewer(src, label) {
    const dialog = document.createElement('dialog');
    dialog.className = 'judge-image-modal';
    dialog.innerHTML = `<button class="judge-image-close" type="button" aria-label="关闭">×</button><img src="${escapeHtml(src)}" alt="${escapeHtml(label)}"><p>${escapeHtml(label)}</p>`;
    document.body.append(dialog);
    dialog.querySelector('.judge-image-close')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  }

  async function loadUploadManifest() {
    try {
      const data = await apiJson(`${API_V2}/judge/scans/${encodeURIComponent(judgeUploadState.key)}/manifest`);
      judgeUploadState.manifest = data.manifest || null;
    } catch { judgeUploadState.manifest = null; }
  }

  function renderUploadViewer() {
    const box = $('#judge-upload-viewer'); if (!box) return;
    const manifest = judgeUploadState.manifest;
    const tabs = $('#judge-upload-tabs');
    if (!manifest) { if (tabs) tabs.hidden = true; box.innerHTML = ''; return; }
    if (tabs) tabs.hidden = false;
    const view = judgeUploadState.view;
    if (view === 'pages') {
      const pages = (manifest.pages || []).filter((page) => page.page_png);
      box.innerHTML = pages.length === 0
        ? '<div class="judge-upload-viewer-empty">没有保存整页图（未开启 keep-pages）</div>'
        : pages.map((page) => {
            const name = String(page.page_png).split('/').pop();
            const src = uploadImageUrl('pages', name);
            return `<div class="judge-upload-item" data-image-src="${escapeHtml(src)}" data-image-label="第 ${page.page ?? ''} 页 ${page.bank_id || ''}（${page.ok ? '通过' : '有问题'}）"><img src="${escapeHtml(src)}" loading="lazy" alt=""><span>第 ${escapeHtml(page.page ?? '')} 页 · ${escapeHtml(page.bank_id || '')} · ${page.ok ? '已归一化' : '检测有问题'}</span></div>`;
          }).join('');
      return;
    }
    const cells = (manifest.pages || []).filter((page) => page.answer && page.answer.cell_img);
    if (cells.length === 0) { box.innerHTML = '<div class="judge-upload-viewer-empty">还没有切出答题区</div>'; return; }
    // 按题号归组：上传后要能「拆分到对应的题目下」看。
    const groups = new Map();
    for (const page of cells) {
      const key = `${page.no ?? '?'}|${page.bank_id || ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(page);
    }
    box.innerHTML = [...groups.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'zh', { numeric: true })).map(([key, pages]) => {
      const [no, bankId] = key.split('|');
      const items = pages.map((page) => {
        const name = String(page.answer.cell_img).split('/').pop();
        const src = uploadImageUrl('cells', name);
        const student = page.student_id ? `学生 ${page.student_id}` : '学号未识别';
        const ink = Number(page.answer.ink_ratio ?? 0) * 100;
        const blank = page.answer?.ink?.blank === true ? ' · 空白' : '';
        return `<div class="judge-upload-item" data-image-src="${escapeHtml(src)}" data-image-label="第 ${page.no ?? ''} 题 ${page.bank_id || ''} · ${student}"><img src="${escapeHtml(src)}" loading="lazy" alt=""><span>${escapeHtml(student)} · 墨迹 ${ink.toFixed(1)}%${blank}</span></div>`;
      }).join('');
      return `<section class="judge-upload-group"><h4>第 ${escapeHtml(no)} 题 · ${escapeHtml(bankId)} <small>${pages.length} 张答题区</small></h4><div class="judge-upload-grid">${items}</div></section>`;
    }).join('');
  }

  function trackJudgeScan(key) {
    if (!JOB || !key) return null;
    const existing = JOB.findActive('judge-scan', (task) => task.context?.scanKey === key || task.id === key);
    if (existing) return existing;
    const scan = judgeUploadState.scan || {};
    const handle = JOB.begin({
      source: 'judge-scan',
      key: `judge-scan-${key}`,
      id: key,
      title: '答题卡检测',
      kind: '扫描检测',
      context: { scanKey: key, name: scan.filename || key },
      status: 'running',
      stage: scan.stage || '检测答题卡',
      percent: 50,
      cancelable: true,
      onProgress(job) {
        if (judgeUploadState.key !== key) return;
        judgeUploadState.scan = { ...(judgeUploadState.scan || {}), ...(job || {}) };
        renderUploadStatus();
      },
      onDone(job) { void judgeScanSettled(key, job); },
      onFail(job, task) { void judgeScanSettled(key, task?.job || job); },
      onCancelled(job) { void judgeScanSettled(key, job); },
      viewResult(task) { void judgeViewScanResult(task); }
    });
    return handle.task;
  }

  async function judgeScanSettled(key, job) {
    if (judgeUploadState.key !== key) return;
    stopUploadPoll();
    if (job) judgeUploadState.scan = { ...(judgeUploadState.scan || {}), ...job };
    // 再取一次扫描详情补齐 graded / filename 等字段；失败则沿用 tracker 快照
    try {
      const data = await apiJson(`${API_V2}/judge/scans/${encodeURIComponent(key)}`);
      if (data.ok === true && data.scan && judgeUploadState.key === key) judgeUploadState.scan = data.scan;
    } catch { /* ignore */ }
    if (judgeUploadState.scan?.status === 'done') {
      try { await loadUploadManifest(); } catch { /* ignore */ }
    }
    await renderUploadPanel();
    void judgeCardsLoad();
  }

  function pollUpload() {
    stopUploadPoll();
    trackJudgeScan(judgeUploadState.key);
  }

  async function judgeViewScanResult(task) {
    const key = task?.context?.scanKey || task?.id || task?.job?.key || '';
    judgeOpenSpaceBestEffort();
    if (!/^[a-f0-9]{12}$/.test(String(key))) return;
    if (judgeUploadState.key === key) await judgeUploadLoad();
    else await openUploadKey(key);
  }

  async function renderUploadPanel() {
    const scan = judgeUploadState.scan;
    const drop = $('#judge-upload-drop');
    const reupload = $('#judge-upload-reupload');
    const source = $('#judge-upload-source');
    const tabs = $('#judge-upload-tabs');
    if (drop) drop.hidden = Boolean(scan);
    if (reupload) { reupload.hidden = !scan; reupload.disabled = Boolean(scan?.graded); }
    if (source) source.hidden = !scan;
    const grade = $('#judge-upload-grade');
    const results = $('#judge-upload-results');
    if (grade) { grade.hidden = !(scan && scan.status === 'done'); grade.disabled = scan?.status !== 'done'; }
    if (results) results.hidden = !scan?.graded;
    if (!scan) { if (tabs) tabs.hidden = true; const viewer = $('#judge-upload-viewer'); if (viewer) viewer.innerHTML = ''; return; }
    renderUploadStatus();
    if (scan.status === 'done') {
      if (!judgeUploadState.manifest) await loadUploadManifest();
      renderUploadViewer();
    } else if (scan.status === 'running') {
      pollUpload();
    }
  }

  async function judgeUploadLoad() {
    const key = judgeUploadState.key;
    if (!key) return;
    stopUploadPoll();
    judgeUploadState.scan = null;
    judgeUploadState.manifest = null;
    try {
      const data = await apiJson(`${API_V2}/judge/scans/${encodeURIComponent(key)}`);
      judgeUploadState.scan = data.scan;
    } catch { judgeUploadState.scan = null; }
    await renderUploadPanel();
  }

  async function openUploadKey(key) {
    if (!/^[a-f0-9]{12}$/.test(String(key || ''))) return;
    try {
      const data = await apiJson(`${API_V2}/judge/scans/${encodeURIComponent(key)}`);
      const scan = data.scan;
      judgeUploadState.ids = Array.isArray(scan?.ids) ? scan.ids : [];
      judgeUploadState.key = key;
      judgeUploadState.view = 'pages';
      const empty = $('#judge-upload-empty'); if (empty) empty.hidden = true;
      const work = $('#judge-upload-work'); if (work) work.hidden = false;
      const bar = $('#judge-upload-batch');
      if (bar) bar.innerHTML = `<span class="judge-batch-mode">批次 ${escapeHtml(key)}</span><span class="judge-batch-ids">${judgeUploadState.ids.map(escapeHtml).join(' · ')}</span>`;
      const title = $('#judge-upload-title'); if (title) title.textContent = scan?.filename || key;
      const meta = $('#judge-upload-meta'); if (meta) meta.textContent = `${judgeUploadState.ids.join('、')} · 基准已锁定`;
      await judgeUploadLoad();
      rememberJudgeKey(key);
      const job = judgeWorkflowState.jobs.find((entry) => entry.scanKey === key);
      if (job) { await openBatchWorkflow(job, 3); }
    } catch (error) { window.alert(error?.message ?? String(error)); }
  }

  async function openJudgeUpload(job) {
    if (!job) return;
    judgeUploadState.ids = Array.isArray(job.ids) ? job.ids : [];
    judgeUploadState.key = job.scanKey || '';
    judgeUploadState.view = 'pages';
    const empty = $('#judge-upload-empty'); if (empty) empty.hidden = true;
    const work = $('#judge-upload-work'); if (work) work.hidden = false;
    const bar = $('#judge-upload-batch');
    if (bar) bar.innerHTML = `<span class="judge-batch-mode">${judgeUploadState.ids.length === 1 ? '单题批次' : `${judgeUploadState.ids.length} 题批次`}</span><span class="judge-batch-ids">${judgeUploadState.ids.map(escapeHtml).join(' · ')}</span>`;
    const title = $('#judge-upload-title'); if (title) title.textContent = job.title || job.id;
    const meta = $('#judge-upload-meta'); if (meta) meta.textContent = `${judgeUploadState.ids.join('、')} · 基准已锁定`;
    judgeUploadState.scan = null;
    if (judgeUploadState.key) await judgeUploadLoad();
    else await renderUploadPanel();
  }

  /** 扫描环境准备（非 /jobs 任务）：探测 GET /judge/scans/runtime，包装成统一任务形状交给 tracker 的单任务轮询。 */
  async function judgeRuntimePoll() {
    let runtime = {};
    try {
      const data = await apiJson(`${API_V2}/judge/scans/runtime`);
      runtime = data.runtime || {};
    } catch { /* 继续轮询 */ }
    const box = $('#judge-upload-status');
    if (box && runtime.status) {
      box.className = 'judge-upload-status';
      box.textContent = `准备扫描环境：${runtime.status}\n${(runtime.log || '').split('\n').slice(-6).join('\n')}`;
    }
    const ready = runtime.ready === true || runtime.status === 'ready';
    const failed = !ready && runtime.status === 'failed';
    return {
      id: 'judge-runtime',
      status: ready ? 'done' : failed ? 'failed' : 'running',
      stage: ready ? '扫描环境已就绪' : '准备扫描环境',
      percent: ready || failed ? 100 : 50,
      error: failed ? (runtime.error || '扫描环境准备失败，请查看日志') : null,
      runtime
    };
  }

  async function ensureUploadRuntime() {
    const button = $('#judge-upload-runtime');
    const existing = JOB.findActive('judge-runtime');
    if (existing) { JOB.openTaskKey(existing.key); return; }
    if (button) { button.disabled = true; button.textContent = '准备中…'; }
    try {
      await apiJson(`${API_V2}/judge/scans/runtime`, { method: 'POST' });
    } catch (error) {
      if (button) { button.disabled = false; button.textContent = '准备扫描环境'; }
      window.alert(error?.message ?? String(error));
      return;
    }
    JOB.begin({
      source: 'judge-runtime',
      key: 'judge-runtime',
      id: 'judge-runtime',
      title: '准备扫描环境',
      kind: '环境准备',
      context: { name: '扫描环境' },
      status: 'running',
      stage: '准备扫描环境',
      percent: 50,
      cancelable: false,
      persist: true,
      pollFn: () => judgeRuntimePoll(),
      onDone(job, task) {
        const btn = $('#judge-upload-runtime');
        if (btn) { btn.hidden = true; btn.disabled = false; btn.textContent = '准备扫描环境'; }
        showToast('扫描环境已就绪，可以重新上传');
        const box = $('#judge-upload-status');
        if (box) { box.className = 'judge-upload-status is-done'; box.textContent = '扫描环境已就绪。'; }
      },
      onFail(job, task) {
        const btn = $('#judge-upload-runtime');
        if (btn) { btn.disabled = false; btn.textContent = '准备扫描环境'; }
        const box = $('#judge-upload-status');
        if (box) { box.className = 'judge-upload-status is-error'; box.textContent = `准备扫描环境失败：${task?.error || job?.error || ''}`; }
      },
      viewResult() {
        judgeOpenSpaceBestEffort();
        const btn = $('#judge-upload-runtime'); if (btn) btn.hidden = false;
      }
    });
  }

  async function uploadJudgePdf(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { window.alert('目前只支持 PDF'); return; }
    const scan = judgeUploadState.scan;
    if (scan?.graded) { window.alert('这批题已经判分，删掉判分数据后才能重新上传'); return; }
    if (scan && !window.confirm('这批题已有答题卡，重新上传会覆盖旧检测结果，继续？')) return;
    const key = judgeUploadState.key;
    if (!key) { window.alert('缺少批次标识'); return; }
    renderUploadStatus('上传中…');
    try {
      const response = await fetch(`${API_V2}/judge/scans/${encodeURIComponent(key)}/upload?ids=${encodeURIComponent(judgeUploadState.ids.join(','))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/pdf', 'x-filename': encodeURIComponent(file.name) },
        body: file
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data.runtime && data.runtime.ready === false) { const runtimeButton = $('#judge-upload-runtime'); if (runtimeButton) runtimeButton.hidden = false; }
        throw new Error(data.error || `上传失败 HTTP ${response.status}`);
      }
      judgeUploadState.scan = data.scan;
      await renderUploadPanel();
      if (data.scan?.status === 'running') pollUpload();
      void judgeCardsLoad();
    } catch (error) {
      const box = $('#judge-upload-status');
      if (box) { box.className = 'judge-upload-status is-error'; box.textContent = `上传失败：${error?.message ?? error}`; }
    }
  }

  /* --------------------------- 判分 / 结果 / 统计 --------------------------- */

  const judgeResultsState = { key: '', data: null };
  const VERDICT_TEXT = { correct: '正确', wrong: '错误', blank: '空白' };

  function lastJudgeKey() { try { return localStorage.getItem('physics-bank-v2.judge-key') || ''; } catch { return ''; } }
  function rememberJudgeKey(key) { try { localStorage.setItem('physics-bank-v2.judge-key', key); } catch { /* ignore */ } }

  function judgeJobView(job) {
    const box = $('#judge-upload-status');
    if (!box) return;
    const raw = job && typeof job.progress === 'object' && job.progress !== null ? job.progress.percent : (job?.percent ?? job?.progress ?? 0);
    const percent = Number.isFinite(Number(raw)) ? Math.round(Number(raw)) : 0;
    const stage = job?.stage || (job && typeof job.progress === 'object' ? job.progress.stage : '') || '';
    box.className = 'judge-upload-status';
    box.textContent = `判分中… ${stage} ${percent}%${job?.error ? `\n${job.error}` : ''}`;
  }

  async function judgeViewGradeResult(task) {
    const scanKey = task?.context?.scanKey || task?.job?.scanKey || '';
    judgeOpenSpaceBestEffort();
    if (scanKey) {
      judgeUploadState.key = scanKey;
      rememberJudgeKey(scanKey);
    }
    questionStats.clear();
    try {
      if (judgeUploadState.key) await judgeUploadLoad();
      await judgeResultsLoad(scanKey || judgeUploadState.key);
      showJudgeTab('results');
    } catch { /* ignore */ }
  }

  async function judgeStartGrade() {
    const key = judgeUploadState.key;
    if (!key) return;
    if (JOB.findActive('judge-grade')) { showToast('已有判分任务在进行，请查看进度弹窗'); return; }
    if (!window.confirm('开始判分：会用 DeepSeek 逐份判分（思考模式约 9 秒/份，有 API 费用）。继续？')) return;
    const button = $('#judge-upload-grade');
    const resetGradeButton = () => { if (button) { button.disabled = false; button.textContent = '开始判分'; } };
    if (button) { button.disabled = true; button.textContent = '判分中…'; }
    const handle = JOB.begin({
      source: 'judge-grade',
      title: `整卷判分 · ${key}`,
      kind: 'AI 判分',
      context: { scanKey: key, name: key },
      onProgress(job) { judgeJobView(job); },
      onDone(job) {
        showToast(`判分完成：${job?.counts?.judgments ?? 0} 份判定`);
        resetGradeButton();
        void (async () => {
          questionStats.clear();
          rememberJudgeKey(key);
          await judgeCardsLoad();
          await judgeUploadLoad();
          await judgeResultsLoad(key);
          showJudgeTab('results');
        })();
      },
      onFail(job, task) {
        resetGradeButton();
        const box = $('#judge-upload-status');
        if (box) { box.className = 'judge-upload-status is-error'; box.textContent = `判分失败：${task?.error || job?.error || '判分失败'}`; }
      },
      onCancelled() {
        resetGradeButton();
        const box = $('#judge-upload-status');
        if (box) { box.className = 'judge-upload-status'; box.textContent = '判分已取消（已产出保留）'; }
      },
      viewResult(task) { void judgeViewGradeResult(task); }
    });
    try {
      const created = await apiJson(`${API_V2}/judge/jobs`, { method: 'POST', body: { scanKey: key, command: 'all', thinking: 'enabled', workers: 3 } });
      if (created.ok !== true) throw new Error(created.error || '创建判分任务失败');
      handle.attach(created.job);
    } catch (error) {
      handle.fail(error);
      resetGradeButton();
      const box = $('#judge-upload-status');
      if (box) { box.className = 'judge-upload-status is-error'; box.textContent = `判分失败：${error?.message ?? error}`; }
    }
  }

  function verdictChip(sub) {
    const text = VERDICT_TEXT[sub.verdict] || sub.verdict;
    const extra = sub.error_tag ? ` · ${sub.error_tag}` : '';
    const title = [sub.student_answer ? `作答：${sub.student_answer}` : '未读到作答', Array.isArray(sub.matched_refs) && sub.matched_refs.length ? `命中 ${sub.matched_refs.join(',')}` : '', sub.break_at ? `断在 ${sub.break_at}` : '', sub.error_note || ''].filter(Boolean).join(' · ');
    return `<span class="judge-verdict judge-verdict--${escapeHtml(sub.verdict || 'blank')}" title="${escapeHtml(title)}">第 ${escapeHtml(sub.sub ?? '')} 问 ${escapeHtml(text)}${escapeHtml(extra)}</span>`;
  }

  function renderJudgeResults() {
    const data = judgeResultsState.data;
    const bar = $('#judge-results-batch');
    const summary = $('#judge-results-summary');
    const list = $('#judge-results-list');
    if (!data) return;
    if (bar) bar.innerHTML = `<span class="judge-batch-mode">批次 ${escapeHtml(data.key)}</span>${data.sheets ? `<span class="judge-batch-ids">${escapeHtml((data.sheets.sheets || []).map((sheet) => sheet.bank_id).join(' · '))}</span>` : ''}`;
    const stats = data.stats || {};
    if (summary) {
      summary.innerHTML = `<div><strong>${stats.rate === null || stats.rate === undefined ? '—' : `${Math.round(stats.rate * 1000) / 10}%`}</strong><span>等权得分率</span></div>
        <div><strong>${stats.correct ?? 0}/${stats.subs_total ?? 0}</strong><span>正确小问 / 总小问</span></div>
        <div><strong>${stats.students ?? 0}</strong><span>份答卷</span></div>
        <div><strong>${stats.questions ?? 0}</strong><span>道题</span></div>
        <div><strong>${stats.needs_human ?? 0}</strong><span>需人工复核</span></div>`;
    }
    if (!list) return;
    if (!data.rows || data.rows.length === 0) {
      const failed = (data.failed || []).map((item) => `<li>${escapeHtml(item.group_id || '')}：${escapeHtml(item.error || '')}</li>`).join('');
      list.innerHTML = `<div class="judge-empty"><strong>还没有判定</strong><p>去「上传答题卡」点「开始判分」。${failed ? '有失败份，见下方。' : ''}</p>${failed ? `<ul>${failed}</ul>` : ''}</div>`;
      return;
    }
    list.innerHTML = data.rows.map((row) => {
      const meta = row.meta || {};
      const student = meta.student || '未识别';
      const flags = (row.flags || []).join(' · ');
      return `<article class="judge-result-row">
        <div class="judge-result-head"><strong>${escapeHtml(student)}</strong><span>${escapeHtml(row.bank_id)} · 第 ${escapeHtml(row.no)} 题</span><span class="judge-status">${escapeHtml(row.attempt || '')}</span><small>置信 ${Math.round((row.confidence ?? 0) * 100)}%</small>${row.needs_human ? '<span class="judge-status judge-status--warn">需人工</span>' : ''}${flags ? `<small>${escapeHtml(flags)}</small>` : ''}</div>
        <div class="judge-result-subs">${(row.subs || []).map(verdictChip).join('')}</div>
        <div class="judge-result-note">模型 ${escapeHtml(meta.model || '')} · 用时 ${escapeHtml(String(meta.elapsed_ms ?? '—'))} ms · 基准 v${escapeHtml(String(meta.answer_key_version ?? '—'))}${meta.usage ? ` · tokens ${escapeHtml(String(meta.usage.prompt_tokens ?? '—'))}/${escapeHtml(String(meta.usage.completion_tokens ?? '—'))}` : ''}</div>
      </article>`;
    }).join('');
  }

  function renderJudgeStats() {
    const data = judgeResultsState.data;
    const summary = $('#judge-stats-summary');
    const list = $('#judge-stats-list');
    const bar = $('#judge-stats-batch');
    if (!data) return;
    const stats = data.stats || {};
    if (bar) bar.innerHTML = `<span class="judge-batch-mode">批次 ${escapeHtml(data.key)}</span><span class="judge-batch-ids">L1 工具箱/judge/${escapeHtml(data.key)}/stats.json · L2 bank/&lt;id&gt;/_stats/judging.json</span>`;
    if (summary) {
      summary.innerHTML = `<div><strong>${stats.rate === null || stats.rate === undefined ? '—' : `${Math.round(stats.rate * 1000) / 10}%`}</strong><span>等权得分率</span></div>
        <div><strong>${stats.correct ?? 0}/${stats.subs_total ?? 0}</strong><span>正确小问 / 总小问</span></div>
        <div><strong>${stats.students ?? 0}</strong><span>份答卷</span></div>
        <div><strong>${stats.needs_human ?? 0}</strong><span>需人工复核</span></div>`;
    }
    if (!list) return;
    const questionRows = (stats.by_question || []).map((item) => `<tr><td>${escapeHtml(item.bank_id)}</td><td class="num">${item.attempts}</td><td class="num">${item.correct}/${item.subs_total}</td><td class="num">${item.rate === null ? '—' : `${Math.round(item.rate * 1000) / 10}%`}</td></tr>`).join('');
    const studentRows = (stats.by_student || []).map((item) => `<tr><td>${escapeHtml(item.student)}</td><td class="num">${item.attempts}</td><td class="num">${item.correct}/${item.subs_total}</td><td class="num">${item.rate === null ? '—' : `${Math.round(item.rate * 1000) / 10}%`}</td></tr>`).join('');
    list.innerHTML = `
      <section class="panel"><h3>按题目</h3><table class="judge-stats-table"><thead><tr><th>题号</th><th>答卷数</th><th>正确/小问</th><th>得分率</th></tr></thead><tbody>${questionRows || '<tr><td colspan="4">暂无</td></tr>'}</tbody></table></section>
      <section class="panel"><h3>按学生</h3><table class="judge-stats-table"><thead><tr><th>学生</th><th>题数</th><th>正确/小问</th><th>得分率</th></tr></thead><tbody>${studentRows || '<tr><td colspan="4">暂无</td></tr>'}</tbody></table></section>`;
  }

  async function judgeResultsLoad(key = '') {
    const target = key || lastJudgeKey();
    if (!target) {
      const list = $('#judge-results-list');
      if (list) list.innerHTML = '<div class="judge-empty"><strong>还没有判分结果</strong><p>先在「上传答题卡」完成检测并开始判分。</p></div>';
      return;
    }
    judgeResultsState.key = target;
    try {
      const data = await apiJson(`${API_V2}/judge/results?key=${encodeURIComponent(target)}`);
      if (data.ok !== true) throw new Error(data.error || '读取判分结果失败');
      judgeResultsState.data = data;
      renderJudgeResults();
      renderJudgeStats();
    } catch (error) {
      const list = $('#judge-results-list');
      if (list) list.innerHTML = `<p class="bank-error">${escapeHtml(error?.message ?? error)}</p>`;
    }
  }

  function renderJudgeBatchBar() {
    const bar = $('#judge-batch-bar'); if (!bar) return;
    const ids = judgeKeysState.ids;
    if (ids.length === 0) { bar.innerHTML = ''; return; }
    const editor = judgeKeysState.editor;
    const scope = editor ? `<span class="judge-batch-editor">编辑器：${escapeHtml(editor.id)} · 本批次 ${editor.visible.length} 题</span>` : '';
    bar.innerHTML = `<span class="judge-batch-mode">${ids.length === 1 ? '单题流程' : `${ids.length} 题批次`}</span><span class="judge-batch-ids">${ids.map(escapeHtml).join(' · ')}</span>${scope}`;
  }

  /** 答案基准里是「查看答案」，题卡要强制带答案/解析，不受题库全局开关影响。 */
  function judgeCardBody(row) {
    const had = state.answerOverrides.has(row.id);
    const before = state.answerOverrides.get(row.id);
    const visible = judgeKeysState.answers.has(row.id);
    state.answerOverrides.set(row.id, visible);
    let html = renderQuestionBody({ id: row.id, excerpt: '', figs: row.figs || [], assets: row.assets || [] }, row.tex || '');
    if (had) state.answerOverrides.set(row.id, before); else state.answerOverrides.delete(row.id);
    if (visible && (row.solutionAnswer || row.solutionAnalysis)) {
      html += `<section class="judge-qcard-ai"><header>AI 答案 / 解析</header><div class="judge-qcard-ai-body">${row.solutionAnswer ? `<h4>答案</h4>${renderMarkdownBlocks(row.solutionAnswer)}` : ''}${row.solutionAnalysis ? `<h4>解析</h4>${renderMarkdownBlocks(row.solutionAnalysis)}` : ''}</div></section>`;
    }
    return html;
  }

  function judgeKeyState(row) {
    if (row.frozen) {
      const points = Number(row.key?.stats?.points);
      const applied = row.applied === true;
      return {
        text: `已冻结 v${escapeHtml(row.key?.version ?? 1)}${applied ? ' · 已回填' : ' · 未回填'}${Number.isFinite(points) ? ` · ${points} 个得分点` : ''}`,
        cls: applied ? 'judge-status--done' : 'judge-status--warn'
      };
    }
    if (row.draft) return { text: row.applied ? '草稿待复核 · 已回填' : '草稿待复核', cls: '' };
    if (row.solution) return { text: '已解析，未拆草稿', cls: '' };
    return { text: row.applied ? '已回填，未冻结' : '未解析', cls: '' };
  }

  function judgeCartItem(row) {
    return state.bank.items.find((item) => item.id === row.id)
      || state.cartData.get(row.id)
      || { id: row.id, type: row.type || '题目', source: row.source || '', excerpt: row.excerpt || '' };
  }

  function judgeAddRowsToCart(rows) {
    const added = [];
    for (const row of rows || []) {
      if (!row?.id || state.cart.has(row.id)) continue;
      const item = judgeCartItem(row);
      state.cart.add(row.id);
      state.cartData.set(row.id, item);
      added.push(row.id);
    }
    if (added.length === 0) { showToast('这些题已经在试题栏里'); return; }
    writeCart();
    renderBank();
    syncCartUI();
    syncJudgeCartButtons();
    syncJudgeBatchActions();
    showToast(`已加入 ${added.length} 道到试题栏（共 ${state.cart.size} 道）`);
  }

  function judgeRemoveFromCart(id) {
    if (!state.cart.has(id)) return;
    state.cart.delete(id);
    state.cartData.delete(id);
    writeCart();
    renderBank();
    syncCartUI();
    syncJudgeCartButtons();
    syncJudgeBatchActions();
    showToast('已移出试题栏');
  }

  function syncJudgeCartButtons() {
    $$('#judge-keys-list [data-key-cart]').forEach((button) => {
      const on = state.cart.has(button.dataset.keyCart);
      button.textContent = on ? '已加入试题栏' : '加入试题栏';
      button.title = on ? '点击移出试题栏' : '加入试题栏';
    });
  }

  function syncJudgeBatchActions() {
    const solve = $('#judge-batch-solve');
    const cart = $('#judge-batch-cart');
    const status = $('#judge-batch-status');
    const rows = Array.isArray(judgeKeysState.rows) ? judgeKeysState.rows : [];
    const batch = judgeKeysState.batch;
    const pending = rows.filter((row) => !row.solution && !row.frozen);
    if (solve) {
      solve.disabled = batch.busy || pending.length === 0;
      solve.textContent = batch.busy ? `批量解析中 ${batch.done}/${batch.total}` : pending.length > 0 ? `批量 AI解析（${pending.length}）` : '全部已解析';
    }
    if (cart) {
      const missing = rows.filter((row) => !state.cart.has(row.id)).length;
      cart.disabled = rows.length === 0 || missing === 0;
      cart.textContent = missing > 0 ? `全部加入试题栏（${missing}）` : '全部已加入试题栏';
    }
    if (status) {
      if (batch.busy) status.textContent = `并发 ${batch.workers} 路 · 完成 ${batch.done}/${batch.total}${batch.failed ? ` · 失败 ${batch.failed}` : ''}`;
      else if (batch.total > 0 && batch.done >= batch.total) status.textContent = `解析完成 ${batch.total - batch.failed}/${batch.total}${batch.failed ? ` · 失败 ${batch.failed}` : ''}`;
      else status.textContent = pending.length > 0 ? `待解析 ${pending.length} 道` : '本批已全部解析';
    }
  }

  function judgeUpdateSolveProgress(id, task) {
    const button = document.querySelector(`[data-key-solve="${CSS.escape(id)}"]`);
    const raw = task && typeof task.progress === 'object' && task.progress !== null ? task.progress.percent : (task?.progress ?? task?.percent);
    const percent = Number.isFinite(Number(raw)) ? Math.round(Number(raw)) : 0;
    const stage = task?.stage || (task && typeof task.progress === 'object' ? task.progress.stage : '') || '解析中';
    if (button && task && !task.settled) {
      button.disabled = true;
      button.textContent = task.status === 'queued' ? '排队中…' : `${stage}${percent ? ` ${percent}%` : ''}`;
    }
    const status = $('#judge-batch-status');
    if (status && judgeKeysState.batch.busy) status.textContent = `并发 ${judgeKeysState.batch.workers} 路 · 完成 ${judgeKeysState.batch.done}/${judgeKeysState.batch.total}${judgeKeysState.batch.failed ? ` · 失败 ${judgeKeysState.batch.failed}` : ''}`;
  }

  async function judgeBatchSolve() {
    if (judgeKeysState.batch.busy) return;
    const pending = judgeKeysState.rows.filter((row) => !row.solution && !row.frozen);
    if (pending.length === 0) { showToast('本批没有待解析的题目'); return; }
    if (!window.confirm(`并行解析本批 ${pending.length} 道题？\n并发 ${judgeKeysState.batch.workers} 路，已有解析/已冻结的题会跳过，有 API 费用。`)) return;
    const workers = Math.max(1, Number(judgeKeysState.batch.workers) || 2);
    judgeKeysState.batch = { busy: true, done: 0, total: pending.length, failed: 0, workers };
    syncJudgeBatchActions();
    try {
      const summary = await judgeRunKeySolveBatch(pending.map((row) => row.id), {
        workers,
        trackBatchState: true,
        notifyEach: true,
        groupTitle: `批量解析答案 · ${pending.length} 题`,
        groupKind: 'AI 解析'
      });
      if (summary.cancelledFlag) showToast('已取消批量解析（已产出保留）');
      else if (summary.failed === 0) showToast(`本批 ${pending.length} 道已全部解析`);
      else showToast(`本批完成 ${pending.length - summary.failed}/${pending.length} 道，失败 ${summary.failed} 道`);
    } finally {
      judgeKeysState.batch.busy = false;
      syncJudgeBatchActions();
      await judgeKeysLoad();
      await judgeCardsLoad();
    }
  }

  function judgeToggleAnswer(id) {
    const row = judgeKeysState.rows.find((entry) => entry.id === id);
    if (!row) return;
    if (judgeKeysState.answers.has(id)) judgeKeysState.answers.delete(id);
    else judgeKeysState.answers.add(id);
    const card = document.querySelector(`.judge-qcard[data-key-row="${CSS.escape(id)}"]`);
    const body = card?.querySelector('.judge-qcard-body');
    if (body) body.innerHTML = judgeCardBody(row);
    const button = card?.querySelector(`[data-key-answer="${CSS.escape(id)}"]`);
    if (button) button.textContent = judgeKeysState.answers.has(id) ? '隐藏答案' : '显示答案';
  }

  async function judgeKeysLoad() {
    const list = $('#judge-keys-list'); if (!list) return;
    const reopen = judgeKeysState.editor?.id ?? '';
    const editorOpen = Boolean(judgeKeysState.editor);
    renderJudgeBatchBar();
    if (judgeKeysState.ids.length === 0) {
      list.innerHTML = '<div class="judge-empty"><strong>还没有答案基准</strong><p>双击出卡记录进入本批次，或先从组卷出卡。</p></div>';
      syncJudgeBatchActions(); syncJudgeCartButtons(); return;
    }
    try {
      const data = await apiJson(`${API_V2}/judge/keys?ids=${encodeURIComponent(judgeKeysState.ids.join(','))}`);
      const rows = Array.isArray(data.keys) ? data.keys : []; judgeKeysState.rows = rows;
      if (judgeWorkflowState.expandedId) {
        judgeWorkflowState.keys[judgeWorkflowState.expandedId] = rows;
        const job = batchJobById(judgeWorkflowState.expandedId);
        if (job) { renderWorkflow(); renderWorkflowRail(job); }
      }
      list.innerHTML = rows.map((row) => {
        const status = judgeKeyState(row);
        return `<article class="judge-qcard" data-key-row="${escapeHtml(row.id)}">
          <header class="judge-qcard-head"><div class="judge-card-title"><strong>${escapeHtml(row.id)}</strong><span class="judge-status ${status.cls}">${status.text}</span><small>${row.key ? `${escapeHtml(row.key.sha256?.slice(0, 16) || '')}` : '尚无冻结基准'}</small></div>
          <div class="judge-card-actions">
            <button class="btn btn--ghost btn--sm" type="button" data-key-answer="${escapeHtml(row.id)}">${judgeKeysState.answers.has(row.id) ? '隐藏答案' : '显示答案'}</button>
            <button class="btn btn--ghost btn--sm" type="button" data-key-cart="${escapeHtml(row.id)}">${state.cart.has(row.id) ? '已加入试题栏' : '加入试题栏'}</button>
            <button class="btn btn--primary btn--sm" type="button" data-key-solve="${escapeHtml(row.id)}">${row.solution ? '重新解析' : 'AI解析'}</button>
            <button class="btn btn--ghost btn--sm" type="button" data-key-review="${escapeHtml(row.id)}"${row.draft ? '' : ' disabled'}>逐行复核</button>
            <button class="btn btn--ghost btn--sm" type="button" data-key-freeze="${escapeHtml(row.id)}"${row.draft ? '' : ' disabled'}>冻结并回填</button>
            <button class="btn btn--ghost btn--sm" type="button" data-key-backfill="${escapeHtml(row.id)}"${row.solution ? '' : ' disabled'}>仅回填</button>
          </div></header>
          <div class="judge-qcard-body">${judgeCardBody(row)}</div>
          <div class="judge-editor-slot" data-editor-slot="${escapeHtml(row.id)}" hidden></div>
        </article>`;
      }).join('');
      syncJudgeBatchActions();
      syncJudgeCartButtons();
      if (!editorOpen && reopen !== '' && rows.some((row) => row.id === reopen && row.draft)) void openJudgeEditor(reopen);
    } catch (error) { list.innerHTML = `<p class="bank-error">${escapeHtml(error?.message ?? error)}</p>`; syncJudgeBatchActions(); }
  }

  async function judgeKeySolve(id, button) {
    if (judgeKeysState.batch.busy) { showToast('批量解析进行中，稍后再单独解析'); return; }
    if (button?.dataset.busy === '1') return;
    const known = judgeKeysState.rows.find((row) => row.id === id);
    const frozenNote = known?.frozen ? '\n\n注意：已冻结的基准不会自动更新，解析完还要再点「冻结并回填」才会写入题库。' : '';
    if (known?.solution && !window.confirm(`已有 AI 解析结果，重新解析会覆盖 solution.json 和草稿，继续？${frozenNote}`)) return;
    if (button) { button.dataset.busy = '1'; button.disabled = true; button.textContent = '解析中…'; }
    const handle = judgeStartKeySolveTracked(id, {
      toastOnDone: true,
      alertOnFail: true,
      onSettle() { if (button) button.dataset.busy = '0'; }
    });
    try {
      const created = await apiJson(`${API_V2}/judge/keys/${encodeURIComponent(id)}/solve`, { method: 'POST', body: { noCache: Boolean(known?.solution) } });
      if (created.ok !== true || !created.task) throw new Error(created.error || '创建解析任务失败');
      handle.attach(created.task);
      await handle.promise;
    } catch (error) {
      handle.fail(error);
      await handle.promise;
    } finally {
      if (button) button.dataset.busy = '0';
      await judgeKeysLoad();
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'gua-scoring-key' || data.type !== 'frozen') return;
    showToast(`${data.bankId || ''} 已冻结`);
    void judgeKeysLoad();
    void judgeCardsLoad();
  });

  async function judgeKeyBackfill(id, button = null) {
    if (!window.confirm(`将 ${id} 的答案和解析回填到题库？会先自动备份。`)) return;
    const label = button?.textContent ?? '';
    if (button) { button.disabled = true; button.textContent = '回填中…'; }
    try {
      const result = await apiJson(`${API_V2}/judge/keys/${encodeURIComponent(id)}/run`, { method: 'POST' });
      if (result.ok !== true) throw new Error(result.error || '回填失败');
      showToast(result.marked === false ? '答案与解析已回填（AI 标记未写入）' : '答案与解析已回填，题目已标记 AI 解答');
      void judgeKeysLoad();
      void judgeCardsLoad();
    } catch (error) {
      window.alert(error?.message ?? String(error));
      if (button) { button.disabled = false; button.textContent = label; }
    }
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('#judge-batch-solve')) { void judgeBatchSolve(); return; }
    if (event.target.closest('#judge-batch-cart')) { judgeAddRowsToCart(judgeKeysState.rows); return; }
    const answer = event.target.closest('[data-key-answer]');
    if (answer) { judgeToggleAnswer(answer.dataset.keyAnswer); return; }
    const cart = event.target.closest('[data-key-cart]');
    if (cart) {
      if (state.cart.has(cart.dataset.keyCart)) judgeRemoveFromCart(cart.dataset.keyCart);
      else judgeAddRowsToCart(judgeKeysState.rows.filter((row) => row.id === cart.dataset.keyCart));
      return;
    }
    const solve = event.target.closest('[data-key-solve]');
    if (solve) { void judgeKeySolve(solve.dataset.keySolve, solve); return; }
    const review = event.target.closest('[data-key-review]');
    if (review) { void openJudgeEditor(review.dataset.keyReview); return; }
    if (event.target.closest('[data-editor-close]')) { hideJudgeEditor(); return; }
    const freeze = event.target.closest('[data-key-freeze]');
    if (freeze) {
      const id = freeze.dataset.keyFreeze;
      void (async () => {
        let saved = '';
        try { saved = localStorage.getItem('physics-bank-v2.freeze-by') || ''; } catch { /* 隐私模式 */ }
        const by = await askText({
          title: `冻结并回填 · ${id}`,
          hint: '冻结会生成 answer_key（判分基准），并把 AI 答案/解析写回题库的 q.tex 与 meta.yml。',
          value: saved,
          placeholder: '署名，例如：王老师',
          okText: '冻结并回填'
        });
        if (by === null) return;
        if (by === '') { window.alert('署名不能为空（会记进 answer_key）'); return; }
        try { localStorage.setItem('physics-bank-v2.freeze-by', by); } catch { /* ignore */ }
        freeze.disabled = true;
        const label = freeze.textContent;
        freeze.textContent = '冻结中…';
        const attempt = async (force) => {
          const result = await apiJson(`${API_V2}/judge/keys/${encodeURIComponent(id)}/freeze`, { method: 'POST', body: { by, force } });
          if (result.ok !== true) throw new Error(result.error || '冻结失败');
          showToast(result.marked === false ? '已冻结并回填（AI 标记未写入）' : '已冻结并回填，题目已标记 AI 解答');
          void judgeKeysLoad();
          void judgeCardsLoad();
        };
        try {
          await attempt(false);
        } catch (error) {
          const message = String(error?.message ?? error);
          if (window.confirm(`冻结校验未通过：\n${message}\n\n忽略校验并强制冻结？`)) {
            try { await attempt(true); } catch (retryError) { window.alert(retryError?.message ?? String(retryError)); }
          } else {
            window.alert(message);
          }
        } finally {
          freeze.disabled = false;
          freeze.textContent = label;
        }
      })();
      return;
    }
    const backfill = event.target.closest('[data-key-backfill]');
    if (backfill) { void judgeKeyBackfill(backfill.dataset.keyBackfill, backfill); return; }
    if (event.target.closest('[data-judge-cancel]')) {
      judgeKeysState.ids = [];
      closeJudgeEditor();
      const detail = $('#judge-keys-detail'); if (detail) detail.hidden = true;
      const batches = $('#judge-keys-batches'); if (batches) batches.hidden = false;
      showJudgeTab('cards');
      void judgeCardsLoad();
      return;
    }
    const action = event.target.closest('[data-card-action]');
    if (!action) return;
    const row = action.closest('[data-card-job]'); if (!row) return;
    const id = row.dataset.cardJob;
    if (action.dataset.cardAction === 'download') { void judgeCardDownload(id); return; }
    if (action.dataset.cardAction === 'cancel') {
      if (!window.confirm('取消这个正在生成的答题卡任务？已产出的部分会保留在任务目录。')) return;
      void apiJson(`${API_V2}/judge/cards/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).then((result) => {
        if (result.ok !== true) window.alert(result.error || result.message || '取消失败');
        else showToast('已请求取消生成');
        void judgeCardsLoad();
      });
      return;
    }
    if (action.dataset.cardAction === 'delete') {
      const job = judgeCardsState.jobs.find((item) => item.id === id);
      const running = ['running', 'queued'].includes(job?.status);
      if (!window.confirm(running ? '该任务仍在生成，删除会终止它并移除产物，确定？' : '删除这个答题卡任务及产物？')) return;
      void apiJson(`${API_V2}/judge/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }).then((result) => { if (result.ok !== true) window.alert(result.error || '删除失败'); void judgeCardsLoad(); });
      return;
    }
    if (action.dataset.cardAction === 'view') { const detail = row.querySelector('.judge-card-detail'); if (detail) detail.hidden = !detail.hidden; }
  });

  function fastBindEvents() {
    $('#fast-model')?.addEventListener('change', (event) => {
      try { localStorage.setItem('physics-bank-v2.fast-intake.model', event.target.value); } catch { /* ignore */ }
      fastSyncRecognizeControls();
    });
    $('#fast-recognize-modes')?.addEventListener('change', (event) => {
      if (!event.target.closest('input[name="fast-recognize-mode"]')) return;
      fastState.notice = null;
      fastSyncRecognizeControls();
    });
    $('#fast-mode')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fast-mode]'); if (!button) return;
      fastState.mode = button.dataset.fastMode === 'pan' ? 'pan' : 'draw';
      $$('#fast-mode button').forEach((entry) => entry.classList.toggle('is-active', entry === button));
      const overlay = $('#fast-overlay'); if (overlay) overlay.style.cursor = fastState.mode === 'pan' ? 'grab' : 'crosshair';
    });
    $('#fast-pdf-file')?.addEventListener('change', (event) => {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file) return;
      // 从入库入口页选择文件：真正选到文件后才切到智能入库卡片（取消选择留在入口页）。
      if (state.space === 'manage' && state.smartTab === 'entry') setSmartTab('crop');
      void fastImportPdf(file);
    });
    $('#fast-image-file')?.addEventListener('change', (event) => {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file) return;
      if (state.space === 'manage' && state.smartTab === 'entry') setSmartTab('crop');
      void fastImportImage(file);
    });
    $('#fast-paste')?.addEventListener('click', () => { void fastPasteImage(); });
    $('#fast-clear-input')?.addEventListener('click', () => clearSmartInput('fast'));
    $('#tex-clear-input')?.addEventListener('click', () => clearSmartInput('tex'));
    document.addEventListener('paste', (event) => {
      const onCrop = state.space === 'manage' && state.manageTab === 'smart' && state.smartTab === 'crop';
      if (!onCrop && !figReplaceState.open) return;
      if (event.target.closest?.('input, textarea')) return;
      const file = Array.from(event.clipboardData?.files ?? []).find((entry) => entry.type.startsWith('image/'));
      if (!file) return;
      event.preventDefault();
      void fastImportImage(file);
    });

    // 翻页：换图模态里候选框绑定当前页坐标，跨页即清空全部框（整页框选只清选中，不动框选区）。
    $('#fast-prev')?.addEventListener('click', () => { if (fastState.page > 0) { if (figReplaceState.open) figReplaceClearRegions('已跨页，候选框已清空'); else fastState.selectedRegionId = ''; void fastLoadPage(fastState.page - 1); } });
    $('#fast-next')?.addEventListener('click', () => { if (fastState.page < (fastState.pageCount || fastState.pages.length) - 1) { if (figReplaceState.open) figReplaceClearRegions('已跨页，候选框已清空'); else fastState.selectedRegionId = ''; void fastLoadPage(fastState.page + 1); } });
    $('#fast-page')?.addEventListener('change', (event) => { const total = fastState.pageCount || fastState.pages.length; const page = Math.max(1, Math.min(total, Number(event.target.value) || 1)); if (figReplaceState.open && page - 1 !== fastState.page) figReplaceClearRegions('已跨页，候选框已清空'); else fastState.selectedRegionId = ''; void fastLoadPage(page - 1); });
    $('#fast-page-image')?.addEventListener('load', () => {
      const page = fastState.pages[fastState.page];
      if (page) { page.width = $('#fast-page-image').naturalWidth; page.height = $('#fast-page-image').naturalHeight; }
      fastRenderBoxes();
    });
    $('#fast-zoom-out')?.addEventListener('click', () => fastZoom(-0.1));
    $('#fast-zoom-in')?.addEventListener('click', () => fastZoom(0.1));
    $('#fast-zoom-fit')?.addEventListener('click', () => { fastState.zoom = 1; fastRenderPages(); });
    const fastWrap = $('#fast-stage-wrap');
    fastWrap?.addEventListener('wheel', (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      fastSetZoom(fastState.zoom * factor, event);
    }, { passive: false });

    $('#fast-clear-regions')?.addEventListener('click', fastClearRegions);
    $('#fast-submit')?.addEventListener('click', () => { void fastSubmitRecognition(); });
    $('#fast-cancel')?.addEventListener('click', () => { void fastCancelRecognition(); });

    // 替换图片模态：借用同一套框选面板；上传/粘贴沿用 fast 的既有绑定。
    $('#fig-replace-cancel')?.addEventListener('click', closeFigureReplace);
    $('#fig-replace-modal')?.addEventListener('cancel', (event) => { event.preventDefault(); closeFigureReplace(); });
    $('#fig-replace-analyze')?.addEventListener('click', () => { void figReplaceAnalyze(); });
    $('#layout-test-engine')?.addEventListener('change', (event) => {
      const picked = String(event.target.value);
      figReplaceState.testEngine = picked === 'current' ? 'current' : 'split';
      if (figReplaceState.open && figReplaceState.mode === 'test' && fastPageData() && !fastState.busy) {
        void figReplaceAnalyze();
      }
    });
    $('#layout-test-export')?.addEventListener('click', layoutTestExportJson);
    $('#fig-replace-restore')?.addEventListener('click', figReplaceRestoreOriginal);
    $('#fig-replace-clear-regions')?.addEventListener('click', () => figReplaceClearRegions('已清除全部候选框'));
    $('#fig-replace-confirm')?.addEventListener('click', () => { void confirmFigureReplace(); });
    // 左侧候选框列表：点行选中（删除按钮除外）；键盘 Enter/Space 同样可选中。
    $('#fig-replace-regions-list')?.addEventListener('click', (event) => {
      const del = event.target.closest('[data-fig-region-delete]');
      if (del) { event.stopPropagation(); figReplaceDeleteRegion(del.dataset.figRegionDelete); return; }
      const row = event.target.closest('[data-fig-region-select]');
      if (row) figReplaceSelectRegion(row.dataset.figRegionSelect);
    });
    $('#fig-replace-regions-list')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('[data-fig-region-select]');
      if (row) { event.preventDefault(); figReplaceSelectRegion(row.dataset.figRegionSelect); }
    });
    // 降噪档位：off / light / strong —— PDF 导入时自动切到 light（见 fastImportPdf 钩子）。
    $('#fig-replace-denoise')?.addEventListener('change', (event) => {
      figReplaceState.denoise = String(event.target.value || 'off');
      if (figReplaceState.open) figReplaceHint(`降噪：${figReplaceDenoiseLabel(figReplaceState.denoise)}（下次点“自动分析版面”生效）`);
    });
    document.addEventListener('click', (event) => {
      // 点遮罩空白处关闭（与取消等价，不写回）。
      if (event.target === $('#fig-replace-modal')) closeFigureReplace();
    });

    $('#fast-region-list')?.addEventListener('change', (event) => { const select = event.target.closest('[data-fast-region-type]'); if (select) fastUpdateRegionType(select.dataset.fastRegionType, select.value); });
    $('#fast-region-list')?.addEventListener('click', (event) => { const button = event.target.closest('[data-fast-region-delete]'); if (button) fastRemoveRegion(button.dataset.fastRegionDelete); });
    $('#fast-overlay')?.addEventListener('pointerdown', fastBeginDraw);
    window.addEventListener('pointermove', fastMoveDraw);
    window.addEventListener('pointerup', fastEndDraw);
  }

  let fastInitialized = false;
  function fastInit() {
    if (fastInitialized) return;
    fastInitialized = true;
    fastBindEvents();
    fastEnsureQuestion();
    void fastLoadProviders();
    fastRender();
  }

  async function fastEnter() {
    fastInit();
    fastRender();
  }

  /* ------------------------------------------------------------------ */
  /* 题库根目录配置 + 首启强制向导（2026-12-03）                        */
  /* ------------------------------------------------------------------ */

  function setSetupMessage(node, text, isError = false) {
    if (!node) return;
    node.hidden = !text;
    node.textContent = text || '';
    node.classList.toggle('is-error', Boolean(isError) && Boolean(text));
  }

  async function browseBankRoot(input, messageNode) {
    const result = await apiJson(`${API_V2}/settings/browse`, { method: 'POST', body: {} });
    if (result.ok === true && result.path) {
      input.value = result.path;
      setSetupMessage(messageNode, '');
    } else if (result.code !== 'cancelled') {
      setSetupMessage(messageNode, result.message || '系统目录对话框不可用，请手动输入路径。', true);
    }
  }

  async function saveBankRoot(value, messageNode) {
    const result = await apiJson(`${API_V2}/settings/bank-root`, { method: 'POST', body: { bankRoot: value } });
    if (result.ok !== true) {
      setSetupMessage(messageNode, result.message || '保存失败，请检查路径。', true);
      return null;
    }
    setSetupMessage(messageNode, '');
    return result;
  }

  async function showSetupGate(status) {
    const gate = $('#setup-gate');
    const input = $('#setup-root-input');
    const msg = $('#setup-msg');
    if (!gate || !input) return;
    input.value = status?.suggest || '';
    gate.hidden = false;
    document.body.classList.add('setup-locked');
    $('#setup-browse')?.addEventListener('click', () => { void browseBankRoot(input, msg); });
    $('#setup-save')?.addEventListener('click', async () => {
      const result = await saveBankRoot(input.value.trim(), msg);
      if (!result) return;
      gate.hidden = true;
      document.body.classList.remove('setup-locked');
      showToast(`题库根目录已设置：${result.bankRoot}（${result.count} 题）`);
      initApp();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') $('#setup-save')?.click();
    });
  }

  async function bindBankRootSettings() {
    const input = $('#bank-root-input');
    const status = await apiJson(`${API_V2}/settings/bank-root`);
    if (status.ok !== true) return;
    if (input && document.activeElement !== input) input.value = status.bankRoot || status.suggest || '';
    if (status.bankRoot) {
      const msg = $('#bank-root-msg');
      if (msg && status.valid === false) setSetupMessage(msg, status.reason || '当前路径校验未通过', true);
    }
    $('#bank-root-browse')?.addEventListener('click', () => { void browseBankRoot(input, $('#bank-root-msg')); });
    $('#bank-root-save')?.addEventListener('click', async () => {
      const result = await saveBankRoot(input.value.trim(), $('#bank-root-msg'));
      if (!result) return;
      showToast(`已切换到 ${result.bankRoot}（${result.count} 题）`);
      if (result.runningTasksHint) window.setTimeout(() => showToast(result.runningTasksHint), 1200);
      void refreshDashboard({ silent: true });
      void loadBank();
      void loadFilterTrees();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                             */
  /* ------------------------------------------------------------------ */

  function closeTopDialog() {
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    const top = dialogs[dialogs.length - 1];
    if (!top) return false;
    if (top.classList.contains('ask-modal') || top.classList.contains('judge-image-modal') || top.classList.contains('judge-editor-modal')) { top.close(); return true; }
    const button = top.querySelector('[data-quick-tool-close],[data-jobs-close],[data-storage-close],[data-job-detail-close],[data-pdf2img-close],#catalog-editor-close,#meta-batch-close,#meta-sheet-close,[data-meta-close],[data-workbench-close]');
    if (button) { button.click(); return true; }
    top.close(); return true;
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (closeTopDialog()) event.preventDefault();
  }, true);

  document.addEventListener('click', (event) => {
    // 点弹窗外的遮罩就关闭：以前只有个别弹窗写了 backdrop 处理。
    if (event.target instanceof HTMLDialogElement && event.target.open) {
      if (!event.target.matches('.meta-modal-mask, .workbench-modal-mask, .fast-flow-modal-mask, .judge-editor-modal')) return;
      const button = event.target.querySelector('[data-quick-tool-close],[data-jobs-close],[data-storage-close],[data-job-detail-close],[data-pdf2img-close],#catalog-editor-close,#meta-batch-close,#meta-sheet-close,[data-meta-close],[data-workbench-close]');
      if (button) button.click(); else event.target.close();
    }
  }, true);

  function initApp() {
    initScene();
    readClockConfig();
    void initFavorites();
    restoreCart();
    // 多标签页同步试题栏：另一标签写入 localStorage 时本页跟随刷新（评审 P2-10）
    if (!window.__pb3CrossTabBound) {
      window.__pb3CrossTabBound = true;
      window.addEventListener('storage', (event) => {
        if (event.key !== CART_STORAGE_KEY) return;
        restoreCart();
        renderBank();
        syncCartUI();
      });
    }
    renderPoem(0);
    bindHomeLeadHeight();
    window.setInterval(rotatePoem, POEM_INTERVAL_MS);
    tickClock();
    window.setInterval(tickClock, 1000);

    mountJudgeWorkflowNodes();
    void loadFeatures();
    // CR-21（M9）：学生不使用题库页/目录树，不预加载（避免无效请求与 selection/resolve 403）
    if (!pb4IsStudent()) {
      loadBank();
      void loadFilterTrees();
    }
    syncCartUI();
    setDrawerTab('cart');

    const initial = parseHash();
    navigate(initial, { fromHash: true });

    bindEvents();
    initPgPicker();
    initSolveBatchDialog();
    renderWorkbenchChipGroups();
    bindCatalogEditorEvents();
    bindMetaSheet();
    // 2026-12-29：题库页悬浮「元数据」入口及浮窗代码已全部清理；工作台知识点/章节树复用 metaTreeState / loadMetaTreeData
    bindCatalogPicker('wb-catalog-input', 'wb-catalog-list', 'wb-catalog-chips', () => workbenchState.item?.catalog ?? [], (list) => { if (!workbenchState.item) return; workbenchState.item.catalog = list; workbenchSetDirty(true); });
    bindCatalogPicker('meta-batch-catalog-input', 'meta-batch-catalog-list', 'meta-batch-catalog-chips', () => metaBatch.catalog ?? [], (list) => { metaBatch.catalog = list; updateMetaBatchPreview(); });
    bindGlobalEvents();
    bindEditModalEvents();
    bindTexEvents();
    initTex();
    // CR-21（M9）：后台管理类加载器仅管理员执行（纯 v3 恒为管理员）；教师/学生跳过，消除 403 噪声
    const adminTools = pb4IsAdmin();
    if (!pb4IsStudent()) {
      refreshDashboard({ silent: true });
      refreshEnvironment({ silent: true });
    }
    if (adminTools) {
      refreshOllama({ silent: true });
      loadExternalProviders({ silent: true });
      void refreshJobs();
      void refreshStorage({ silent: true });
      if (state.space !== 'trash') void loadTrash();
      window.setInterval(() => { if (!document.hidden && !isDialogOpen($('#jobs-modal'))) void refreshJobs(); }, 15000);
      window.setInterval(() => { if (!document.hidden && !isDialogOpen($('#storage-modal'))) void refreshStorage({ silent: true }); }, 60000);
      void bindBankRootSettings();
    }
  }

  /** 首启拦截：未配置题库根就只显示向导，绝不加载可能为空的库。 */
  async function init() {
    if (window.__PB4_GATE__) {
      // CR-19（M7 前端融合）：v4 模式启动门——未登录只显示登录舞台，登录成功后放行；纯 v3 模式无此属性
      try { initScene(); } catch { /* ignore */ }
      await window.__PB4_GATE__.ready;
    }
    if (pb4IsAdmin()) {
      try {
        const status = await apiJson(`${API_V2}/settings/setup-status`);
        if (status.ok === true && status.needsSetup === true) { await showSetupGate(status); return; }
      } catch { /* 接口不可用时按旧流程进主界面，避免把用户锁在外面 */ }
    }
    initApp();
  }

  /** CR-21（M9）：拉取 q.tex 并合并进 state.bank.texts（与题库页同一 fetchItemTexts 管线）。 */
  async function pb3LoadTexts(ids) {
    try {
      const result = await fetchItemTexts(ids);
      if (result && result.texts && typeof result.texts === 'object') Object.assign(state.bank.texts, result.texts);
      return result || { ok: false, texts: {} };
    } catch (error) {
      return { ok: false, message: String(error?.message ?? error), texts: {} };
    }
  }

  // 暴露只读渲染器：供组卷选题卡片（assets/question-pick-card.js）复用与精品卷同一套题卡渲染。
  window.__pbQuestionRender = {
    body(item, texts) {
      try { return renderQuestionBody(item, null, false, { texts: texts || {}, cart: new Set(), answerOverrides: new Map(), showAnswers: false }); }
      catch { return `<div class="q-card-excerpt">${escapeHtml(item?.excerpt || '（片段为空）')}</div>`; }
    },
    typeChip(item) { try { return renderQuestionTypeChip(item); } catch { return ''; } },
    meta(item, texts) {
      try { return renderQuestionMeta(item, { texts: texts || {}, cart: new Set(), answerOverrides: new Map(), showAnswers: false }); }
      catch { return ''; }
    },
    hasAnswer(item, texts) { try { return questionHasAnswer(item, { texts: texts || {} }); } catch { return false; } },
    shortOf(item) { try { return shortOf(item); } catch { return String(item?.excerpt || item?.title || item?.id || ''); } },
    /** M8：收藏融合页复用完整题库题卡（含收藏/纠错/加入试题栏；接全局 state.cart） */
    card(item) {
      try { return renderQuestionCard(item); }
      catch (error) { console.error('render favorite card failed', item && item.id, error); return ''; }
    },
    toggleCartItem(item) {
      try {
        if (item && !state.cart.has(item.id)) state.cartData.set(item.id, item);
        toggleCart(item.id);
      } catch { /* ignore */ }
    },
    /** M9：收藏页等复用题库题卡完整管线（拉 q.tex → renderQuestionCard；含公式/题图/双态答案） */
    loadTexts(ids) { return pb3LoadTexts(ids); },
    /**
     * M9：渲染并与题库页同源的题卡列表（点击题卡切答案、加入/移出试题栏、勾选同步）。
     * container 传 DOM 容器，items 传题目对象数组（与题库列表同形）。
     */
    async mountCardList(container, items) {
      if (!container) return;
      const list = (Array.isArray(items) ? items : []).filter(Boolean);
      const byId = new Map(list.map((item) => [String(item.id), item]));
      container.__pb3Items = byId;
      const repaintAll = () => {
        container.querySelectorAll('.q-card').forEach((card) => {
          const cardId = card.dataset.id || '';
          const cardItem = container.__pb3Items?.get(String(cardId));
          if (!cardItem) return;
          try { replaceCardNode(card, renderQuestionCard(cardItem)); } catch (error) { console.error('render favorite card failed', cardId, error); }
        });
      };
      if (!container.__pb3CardListBound) {
        container.__pb3CardListBound = true;
        const cardOf = (target) => {
          const card = target?.closest ? target.closest('.q-card') : null;
          if (!card) return null;
          const id = card.dataset.id || '';
          return { card, id, item: container.__pb3Items?.get(String(id)) || null };
        };
        container.addEventListener('click', (event) => {
          const cartToggle = event.target.closest ? event.target.closest('[data-cart-toggle]') : null;
          if (cartToggle) {
            event.preventDefault();
            event.stopPropagation();
            const hit = cardOf(cartToggle);
            const id = cartToggle.dataset.cartToggle || '';
            const item = container.__pb3Items?.get(String(id)) || hit?.item;
            if (item && !state.cart.has(id)) state.cartData.set(id, item);
            toggleCart(id);
            repaintAll();
            return;
          }
          if (event.target.closest && (event.target.closest('a') || event.target.closest('.q-check') || event.target.closest('.q-edit'))) return;
          const hit = cardOf(event.target);
          if (!hit || !hit.item) return;
          const next = !cardAnswersVisible(hit.id);
          state.answerOverrides.set(hit.id, next);
          toggleCardAnswerVisibility(hit.card, next, () => {
            try { replaceCardNode(hit.card, renderQuestionCard(hit.item)); } catch { /* ignore */ }
          });
        });
        container.addEventListener('change', (event) => {
          const input = event.target.closest ? event.target.closest('input[data-select]') : null;
          if (!input) return;
          const id = input.dataset.select || '';
          const item = container.__pb3Items?.get(String(id));
          if (item && input.checked && !state.cart.has(id)) state.cartData.set(id, item);
          toggleCart(id, input.checked);
          repaintAll();
        });
      }
      const missing = list.map((item) => item.id).filter((id) => typeof state.bank.texts[id] !== 'string');
      if (missing.length > 0) await pb3LoadTexts(missing);
      container.innerHTML = list.map((item) => {
        try { return renderQuestionCard(item); }
        catch (error) {
          console.error('render favorite card failed', item?.id, error);
          return `<article class="q-card" data-id="${escapeHtml(item?.id ?? '')}"><div class="q-card-main"><div class="q-card-head"><span class="q-card-id">${escapeHtml(item?.id ?? '未知题目')}</span></div><div class="bank-error"><strong>这道题卡渲染失败</strong></div></div></article>`;
        }
      }).join('');
    },
    /** 考试阅卷·卷卡页右栏「当前试卷详情」复用精品卷详情题卡（只读，无试题栏/编辑操作）。 */
    paperCard(item, options = {}) {
      try {
        return renderQuestionCard(item, {
          texts: options?.texts || {},
          cart: new Set(),
          answerOverrides: options?.answerOverrides instanceof Map ? options.answerOverrides : new Map(),
          showAnswers: options?.showAnswers === true
        }, { readonly: true });
      } catch { return ''; }
    }
  };

  /* ------------------------------------------------------------------ */
  /* CR-21（M9）：精品卷卡片/书封渲染器暴露给 v4 页面复用                */
  /* ------------------------------------------------------------------ */
  window.__pbV3Papers = {
    async ensureNodes() {
      try {
        if (!Array.isArray(state.paperGallery.nodes) || state.paperGallery.nodes.length === 0) {
          if (typeof loadPaperGallery === 'function') await loadPaperGallery();
        }
      } catch { /* ignore */ }
      return state.paperGallery.nodes ?? [];
    },
    paperBookHtml(node, opts = {}) { try { return pgPaperBookHtml(node, opts); } catch { return ''; } },
    paperCardHtml(node, opts = {}) { try { return pgPaperCardHtml(node, opts); } catch { return ''; } }
  };

  /* ------------------------------------------------------------------ */
  /* AI批量求解：确认弹窗 / 任务跟踪 / 进度清单与驱动（后端 solve-batch）  */
  /* ------------------------------------------------------------------ */

  const SOLVE_BATCH_CONC_STORAGE = 'physics-bank-v2.solve-batch.concurrency';
  const SOLVE_BATCH_CONC_OPTIONS = [1, 3, 5];
  const solveBatchConfirm = { open: false, scope: 'paper', paperId: '', itemIds: [], name: '', plan: null, busy: false, seq: 0, concurrency: 3 };

  function readSolveBatchConcurrency() {
    try {
      const n = Number(localStorage.getItem(SOLVE_BATCH_CONC_STORAGE));
      return SOLVE_BATCH_CONC_OPTIONS.includes(n) ? n : 3;
    } catch { return 3; }
  }
  function saveSolveBatchConcurrency(n) {
    try { localStorage.setItem(SOLVE_BATCH_CONC_STORAGE, String(n)); } catch { /* ignore */ }
  }

  function solveBatchItems(task) {
    const items = task?.job?.result?.items ?? task?.result?.items ?? [];
    return Array.isArray(items) ? items : [];
  }
  function solveBatchCounts(task) {
    const job = task?.job || {};
    const result = job.result || {};
    const items = solveBatchItems(task);
    const done = items.filter((item) => item.status === 'done').length;
    const failed = items.filter((item) => item.status === 'failed').length;
    const skipped = items.filter((item) => item.status === 'skipped').length;
    const cancelled = items.filter((item) => item.status === 'cancelled').length;
    const total = Number(result.total) || items.length;
    return { done, failed, skipped, cancelled, total, applied: Number(result.applied) || done };
  }
  function solveBatchTaskProgress(task) {
    const c = solveBatchCounts(task);
    return `${c.applied}/${c.total}`;
  }
  function solveBatchElapsedText(startedAt) {
    const seconds = Math.max(0, Math.floor((Date.now() - (Number(startedAt) || Date.now())) / 1000));
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function solveBatchRowHtml(item) {
    const status = String(item?.status || 'pending');
    const cls = status === 'failed' ? 'is-failed'
      : status === 'cancelled' ? 'is-cancelled'
        : (status === 'done' || status === 'skipped') ? 'is-done'
          : status === 'running' ? 'is-active' : 'is-pending';
    const icon = status === 'done' ? '✓'
      : status === 'failed' ? '✕'
        : (status === 'skipped' || status === 'cancelled') ? '–'
          : status === 'running' ? '<span class="ai-prog-spinner" aria-hidden="true"></span>' : '·';
    const info = status === 'done' ? '已应用'
      : status === 'failed' ? '失败'
        : status === 'skipped' ? '跳过'
          : status === 'cancelled' ? '已取消'
            : status === 'running' ? (item.stage || '求解中') : '等待中';
    const label = `${item.seq ?? ''}. ${item.id}${item.type ? ` · ${item.type}` : ''}`;
    let html = `<div class="ai-prog-row ${cls}" data-sb-item="${escapeHtml(item.id)}">`;
    html += `<span class="ai-prog-row-icon" aria-hidden="true">${icon}</span>`;
    html += `<span class="ai-prog-row-title" title="${escapeHtml(label)}"><span class="ai-prog-item-id">${escapeHtml(label)}</span></span>`;
    html += `<span class="ai-prog-row-info">${escapeHtml(info)}</span>`;
    if (status === 'failed' && item.error) html += `<div class="ai-prog-item-error">${escapeHtml(String(item.error))}</div>`;
    if (item.answerMismatch) html += '<div class="ai-prog-item-warn">答案与解析不一致（已保留原答案）</div>';
    html += '</div>';
    return html;
  }

  function solveBatchBodyKey(task) {
    const items = solveBatchItems(task);
    return JSON.stringify({
      s: task.status, st: task.stage, p: task.percent, e: task.error || '',
      c: task.cancelError || '', pr: task.cancelRequested ? 1 : 0,
      i: items.map((it) => [it.id, it.status, it.stage, it.error || '', it.answerMismatch ? 1 : 0])
    });
  }

  function solveBatchBodyHtml(task) {
    const job = task.job || {};
    const c = solveBatchCounts(task);
    const items = solveBatchItems(task);
    const percent = task.percent === null || task.percent === undefined ? 0 : Math.max(0, Math.min(100, Math.round(Number(task.percent) || 0)));
    const indeterminate = !task.settled && (task.indeterminate || task.percent === null);
    const mismatch = items.filter((it) => it.answerMismatch).length;
    const stageText = task.settled
      ? (task.status === 'done' ? '已完成' : task.status === 'partial' ? '部分完成' : task.status === 'failed' ? '失败' : task.status === 'cancelled' ? '已取消' : (task.stage || '已结束'))
      : (task.stage || '处理中');
    const countParts = [`已应用 ${c.applied} / ${c.total}`];
    if (c.failed) countParts.push(`失败 ${c.failed}`);
    if (c.skipped) countParts.push(`跳过 ${c.skipped}`);
    const elapsed = solveBatchElapsedText(job.startedAt || task.startedAt);
    let html = '';
    html += '<div class="ai-prog-statusline">';
    html += `<span class="ai-prog-stage" data-prog-stage>${escapeHtml(stageText)}</span>`;
    html += `<span class="ai-prog-pct" data-prog-pct>${indeterminate ? '处理中' : `${percent}%`}</span>`;
    html += '</div>';
    html += `<div class="ai-prog-track${indeterminate ? ' is-indeterminate' : ''}" data-prog-bar role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${indeterminate ? 0 : percent}" aria-label="批量求解进度"><i style="width:${indeterminate ? 38 : percent}%"></i></div>`;
    html += `<div class="ai-prog-meta"><span>${escapeHtml(countParts.join(' · '))}</span><span>已用时 <span class="ai-prog-mono" data-prog-elapsed>${escapeHtml(elapsed)}</span></span></div>`;
    html += `<div class="ai-prog-list" id="ai-prog-items" tabindex="-1">${items.map(solveBatchRowHtml).join('')}</div>`;
    if (task.cancelError) html += `<div class="ai-prog-note is-bad">取消失败：${escapeHtml(task.cancelError)}</div>`;
    if (!task.settled && task.pollError) html += `<div class="ai-prog-note" data-prog-pollnote>连接中断，正在重试：${escapeHtml(task.pollError)}</div>`;
    if (!task.settled && task.cancelRequested) html += '<div class="ai-prog-note">正在请求取消，当前题写入完成后停止…</div>';
    if (task.settled) {
      if (task.status === 'failed') {
        html += `<div class="ai-prog-error" role="alert">${escapeHtml(task.error || '批量求解失败')}</div>`;
      } else if (task.status === 'cancelled') {
        html += '<div class="ai-prog-summary">任务已取消，已写入题库的题目会保留</div>';
      } else {
        const parts = [`已应用 ${c.applied} 题`];
        if (c.skipped) parts.push(`跳过 ${c.skipped} 题`);
        if (c.failed) parts.push(`失败 ${c.failed} 题`);
        html += `<div class="ai-prog-summary">${escapeHtml(parts.join('，'))}</div>`;
        if (c.failed) html += '<div class="ai-prog-note">失败题目可点「重试失败项」重新发起；已应用的题目不会重复写入</div>';
      }
      if (mismatch) html += `<div class="ai-prog-note">其中 ${mismatch} 题 AI 答案与原有答案不一致：已保留原答案，仅补写解析</div>`;
    }
    return html;
  }

  function solveBatchFooter(task) {
    const c = solveBatchCounts(task);
    if (!task.settled) {
      const buttons = [];
      if (task.cancelable && !task.cancelRequested) buttons.push({ action: 'cancel', label: '取消任务', variant: 'danger', taskKey: task.key });
      else if (task.cancelRequested) buttons.push({ action: 'cancel', label: '正在取消…', variant: 'danger', disabled: true, taskKey: task.key });
      buttons.push({ action: 'minimize', label: '后台运行', variant: 'ghost' });
      return buttons;
    }
    if ((task.status === 'done' || task.status === 'partial') && c.failed > 0) {
      return [
        { action: 'close', label: '关闭', variant: 'ghost', taskKey: task.key },
        { action: 'retry-failed', label: '重试失败项', variant: 'primary', primary: true, taskKey: task.key }
      ];
    }
    return [{ action: 'close', label: '关闭', variant: 'primary', primary: true, taskKey: task.key }];
  }

  function solveBatchBeginTrack(job, context = {}, { autoOpen = true } = {}) {
    if (!JOB || !job?.id) return null;
    const existing = JOB.findByJobId(job.id);
    if (existing) { if (autoOpen) JOB.openTaskKey(existing.key); return existing; }
    const handle = JOB.begin({
      source: 'solve-batch',
      key: `solve-batch-${job.id}`,
      id: job.id,
      title: 'AI批量求解',
      kind: '批量求解',
      context: {
        paperId: context.paperId || job.paperId || '',
        name: context.name || job.name || '',
        scope: context.scope || job.scope || ''
      },
      job,
      autoOpen,
      onProgress: () => { syncSolveBatchDetailButton(); },
      onSettled: (settledJob, task) => { void solveBatchAfterSettled(task); }
    });
    return handle?.task || null;
  }

  function syncSolveBatchDetailButton() {
    if (state.space !== 'papers') return;
    const detail = state.paperGallery.detail;
    if (!detail) return;
    const active = JOB ? JOB.findActive('solve-batch', (task) => task.context?.paperId === detail.id || task.job?.paperId === detail.id) : null;
    if (!active) return;
    const btn = document.querySelector(`[data-pg-action="solve-missing"][data-pg-id="${CSS.escape(detail.id)}"]`);
    if (!btn) return;
    const text = `AI批量求解中 ${solveBatchTaskProgress(active)}`;
    if (btn.textContent.trim() !== text) btn.textContent = text;
    btn.title = '查看 AI批量求解进度';
  }

  async function solveBatchAdoptActiveForPaper(paperId) {
    if (!pb4IsAdmin() || !JOB || !paperId) return; // CR-21：AI批量求解为管理员能力，不对教师/学生发 jobs 查询
    try {
      const result = await apiJson(`${API_V2}/jobs?type=solve-batch&limit=50`);
      const jobs = Array.isArray(result.jobs) ? result.jobs : [];
      const active = jobs.filter((job) => (job.status === 'running' || job.status === 'queued') && job.paperId === paperId);
      if (active.length === 0) return;
      let added = false;
      for (const job of active) {
        if (JOB.findByJobId(job.id)) continue;
        solveBatchBeginTrack(job, { paperId, name: job.name || '', scope: job.scope || 'paper' }, { autoOpen: false });
        added = true;
      }
      if (added && state.space === 'papers' && state.paperGallery.detail?.id === paperId) renderPaperDetail();
      syncSolveBatchDetailButton();
    } catch { /* ignore */ }
  }

  async function refreshPaperDetailAfterSolve(paperId) {
    if (state.space !== 'papers') return;
    const detail = state.paperGallery.detail;
    if (!detail || detail.id !== paperId) return;
    const keep = {
      view: detail.view === 'type' ? 'type' : 'order',
      style: detail.style === 'simple' ? 'simple' : 'full',
      showAnswers: detail.showAnswers === true,
      answerOverrides: detail.answerOverrides,
      scrollTop: pgDetailScrollTop()
    };
    await openPaperDetail(paperId, { inline: detail.inline === true, syncHash: false });
    const fresh = state.paperGallery.detail;
    if (fresh?.id === paperId) {
      fresh.view = keep.view;
      fresh.style = keep.style;
      fresh.showAnswers = keep.showAnswers;
      if (keep.answerOverrides instanceof Map) fresh.answerOverrides = keep.answerOverrides;
      renderPaperDetail();
      pgDetailSetScrollTop(keep.scrollTop);
      syncDetailScrollState(pgDetailScrollEl(fresh));
    }
  }

  async function solveBatchAfterSettled(task) {
    if (!task) return;
    syncSolveBatchDetailButton();
    const paperId = task.context?.paperId || task.job?.paperId || '';
    const c = solveBatchCounts(task);
    if (task.status === 'done' || task.status === 'partial') {
      const parts = [`已应用 ${c.applied} 题`];
      if (c.skipped) parts.push(`跳过 ${c.skipped} 题`);
      if (c.failed) parts.push(`失败 ${c.failed} 题`);
      showToast(`AI批量求解完成：${parts.join('，')}`);
    } else if (task.status === 'failed') {
      showToast('AI批量求解失败，请查看任务详情');
    }
    if (paperId) await refreshPaperDetailAfterSolve(paperId);
    else if (state.space === 'bank') void loadBank();
  }

  async function solveBatchOpenJobById(jobId, context = {}) {
    if (!JOB || !jobId) return false;
    try {
      const res = await apiJson(`${API_V2}/jobs/${encodeURIComponent(jobId)}`);
      if (res.ok === true && res.job) {
        const task = solveBatchBeginTrack(res.job, {
          paperId: context.paperId || res.job.paperId || '',
          name: context.name || res.job.name || '',
          scope: context.scope || res.job.scope || ''
        }, { autoOpen: true });
        if (task) JOB.openTaskKey(task.key);
        return true;
      }
    } catch { /* ignore */ }
    return false;
  }

  async function solveBatchRetryFailed(task) {
    const failedIds = solveBatchItems(task).filter((item) => item.status === 'failed').map((item) => item.id);
    if (failedIds.length === 0) return;
    try {
      const retryConcurrency = Number(task?.job?.concurrency) || 3;
      const result = await apiJson(`${API_V2}/jobs`, {
        method: 'POST',
        body: { type: 'solve-batch', kind: 'solve-batch', scope: 'items', itemIds: failedIds, concurrency: retryConcurrency }
      });
      if (result.ok !== true) {
        if (result.code === 'batch-active' && result.data?.activeJobId) {
          await solveBatchOpenJobById(result.data.activeJobId, { paperId: task.context?.paperId || '', name: task.context?.name || '' });
          return;
        }
        throw new Error(result.error || result.message || '创建重试任务失败');
      }
      solveBatchBeginTrack(result.job, {
        paperId: task.context?.paperId || '',
        name: task.context?.name || result.job?.name || '',
        scope: task.context?.scope || result.job?.scope || ''
      }, { autoOpen: true });
      showToast(`已创建重试任务（${failedIds.length} 题）`);
    } catch (error) {
      showToast(`重试失败：${error?.message ?? error}`);
    }
  }

  function solveBatchConfirmBodyHtml(plan) {
    if (!plan) return '';
    if (plan.nothingToDo) {
      let html = '<div class="ai-prog-summary">这些题目都已有解析，无需再求解。</div>';
      const hasAnalysisSkip = (plan.skipped ?? []).filter((s) => s.reason === 'hasAnalysis').length;
      const anomalySkip = (plan.skipped ?? []).filter((s) => s.reason === 'analysisNoAnswer').length;
      const notes = [];
      if (hasAnalysisSkip) notes.push(`已有解析 ${hasAnalysisSkip} 题`);
      if (anomalySkip) notes.push(`有解析无答案 ${anomalySkip} 题（不自动处理）`);
      if (notes.length) html += `<div class="ai-prog-note">${escapeHtml(notes.join(' · '))}</div>`;
      return html;
    }
    const b = plan.breakdown ?? {};
    const parts = [];
    if (b.noAnswer) parts.push(`无答案 ${b.noAnswer}`);
    if (b.answerNoAnalysis) parts.push(`有答案无解析 ${b.answerNoAnalysis}`);
    const skippedNotes = [];
    const skipped = Array.isArray(plan.skipped) ? plan.skipped : [];
    const hasAnalysisSkip = skipped.filter((s) => s.reason === 'hasAnalysis').length;
    const anomalySkip = skipped.filter((s) => s.reason === 'analysisNoAnswer').length;
    const notFound = skipped.filter((s) => s.reason === 'notFound').length;
    if (hasAnalysisSkip) skippedNotes.push(`已有解析 ${hasAnalysisSkip} 题`);
    if (anomalySkip) skippedNotes.push(`有解析无答案 ${anomalySkip} 题（不自动处理）`);
    if (notFound) skippedNotes.push(`题库中不存在 ${notFound} 题`);
    const rows = [];
    rows.push(`<div class="sb-fact"><b>缺解析</b><span>${escapeHtml(`${plan.missing} 题${parts.length ? `（${parts.join(' · ')}）` : ''}`)}</span></div>`);
    if (skippedNotes.length) rows.push(`<div class="sb-fact is-muted"><b>将跳过</b><span>${escapeHtml(skippedNotes.join(' · '))}</span></div>`);
    rows.push('<div class="sb-fact"><b>写回</b><span>自动写入 q.tex 与元数据，写入前备份；已有答案的题只补解析、不改答案</span></div>');
    if (plan.provider) rows.push(`<div class="sb-fact"><b>模型</b><span>${escapeHtml(`${plan.provider.name}${plan.provider.model ? ` · ${plan.provider.model}` : ''}`)}</span></div>`);
    else rows.push('<div class="sb-fact is-warn"><b>模型</b><span>尚未配置可用的外部模型，请先到设置里添加</span></div>');
    const conc = SOLVE_BATCH_CONC_OPTIONS.includes(solveBatchConfirm.concurrency) ? solveBatchConfirm.concurrency : 3;
    const concButtons = SOLVE_BATCH_CONC_OPTIONS.map((n) => `<button type="button" class="sb-conc-btn${n === conc ? ' is-active' : ''}" data-sb-concurrency="${n}" aria-pressed="${n === conc ? 'true' : 'false'}"${solveBatchConfirm.busy ? ' disabled' : ''}>${n}</button>`).join('');
    rows.push(`<div class="sb-fact"><b>并发</b><span class="sb-conc-wrap"><span class="sb-conc" role="group" aria-label="同时求解题数">${concButtons}</span><span class="sb-conc-hint">${conc === 1 ? '逐题串行' : `最多 ${conc} 题同时求解`}</span></span></div>`);
    rows.push(`<div class="sb-fact is-muted"><b>执行</b><span>共 ${escapeHtml(String(plan.missing))} 题，${conc === 1 ? '后台逐题求解' : `后台求解，最多同时 ${conc} 题`}；可最小化，关闭窗口不会中断</span></div>`);
    return `<div class="sb-facts">${rows.join('')}</div>`;
  }

  function solveBatchRenderConfirm() {
    const dialog = $('#solve-batch-confirm');
    if (!dialog) return;
    const st = solveBatchConfirm;
    const body = dialog.querySelector('#sb-confirm-body');
    const sub = dialog.querySelector('#sb-confirm-sub');
    const start = dialog.querySelector('#sb-confirm-start');
    const title = dialog.querySelector('#sb-confirm-title');
    if (title) title.textContent = 'AI批量求解';
    if (sub) { sub.textContent = st.name || ''; sub.hidden = !st.name; }
    if (body) body.innerHTML = st.plan ? solveBatchConfirmBodyHtml(st.plan) : '<div class="ai-prog-statusline"><span class="ai-prog-stage">正在检查题目…</span></div>';
    if (start) {
      start.disabled = st.busy || !st.plan || st.plan.nothingToDo || !st.plan.provider;
      start.textContent = st.busy ? '正在创建…' : '开始求解';
    }
  }

  function closeSolveBatchConfirm() {
    const dialog = $('#solve-batch-confirm');
    solveBatchConfirm.open = false;
    solveBatchConfirm.plan = null;
    solveBatchConfirm.busy = false;
    if (dialog?.open) { try { dialog.close(); } catch { dialog.removeAttribute('open'); } }
  }

  async function solveBatchOpenConfirm(opts) {
    const dialog = $('#solve-batch-confirm');
    if (!dialog) return;
    const seq = ++solveBatchConfirm.seq;
    solveBatchConfirm.open = true;
    solveBatchConfirm.scope = opts.scope === 'bank' ? 'bank' : 'paper';
    solveBatchConfirm.paperId = opts.paperId || '';
    solveBatchConfirm.itemIds = Array.isArray(opts.itemIds) ? [...opts.itemIds] : [];
    solveBatchConfirm.name = opts.name || '';
    solveBatchConfirm.plan = null;
    solveBatchConfirm.busy = false;
    solveBatchConfirm.concurrency = readSolveBatchConcurrency();
    solveBatchRenderConfirm();
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    try {
      const payload = solveBatchConfirm.scope === 'paper' ? { paperId: solveBatchConfirm.paperId } : { itemIds: solveBatchConfirm.itemIds };
      const result = await apiJson(`${API_V2}/solve-batch/plan`, { method: 'POST', body: payload });
      if (seq !== solveBatchConfirm.seq || !solveBatchConfirm.open) return;
      if (result.ok !== true) throw new Error(result.error || result.message || '预检失败');
      solveBatchConfirm.plan = result;
      if (!result.name && solveBatchConfirm.name) result.name = solveBatchConfirm.name;
    } catch (error) {
      if (seq !== solveBatchConfirm.seq) return;
      const body = dialog.querySelector('#sb-confirm-body');
      if (body) body.innerHTML = `<div class="ai-prog-error" role="alert">${escapeHtml(String(error?.message ?? error))}</div>`;
      return;
    }
    solveBatchRenderConfirm();
  }

  async function solveBatchConfirmStart() {
    const st = solveBatchConfirm;
    if (!st.open || st.busy) return;
    const plan = st.plan;
    if (!plan || plan.nothingToDo) return;
    if (!plan.provider) { showToast('请先在设置里添加外部模型'); return; }
    st.busy = true;
    solveBatchRenderConfirm();
    try {
      const payload = { type: 'solve-batch', kind: 'solve-batch', scope: st.scope };
      payload.concurrency = SOLVE_BATCH_CONC_OPTIONS.includes(st.concurrency) ? st.concurrency : 3;
      if (st.scope === 'paper') payload.paperId = st.paperId;
      else payload.itemIds = st.itemIds;
      const result = await apiJson(`${API_V2}/jobs`, { method: 'POST', body: payload });
      if (result.ok !== true) {
        if (result.code === 'batch-active' && result.data?.activeJobId) {
          const jobId = result.data.activeJobId;
          const context = { paperId: st.paperId, name: st.name, scope: st.scope };
          closeSolveBatchConfirm();
          const opened = await solveBatchOpenJobById(jobId, context);
          if (!opened) showToast('该批题目已有求解任务在运行');
          else showToast('该批题目已有求解任务在运行，已打开进度');
          return;
        }
        throw new Error(result.error || result.message || '创建任务失败');
      }
      const context = { paperId: st.paperId, name: st.name || result.job?.name || '', scope: st.scope };
      closeSolveBatchConfirm();
      solveBatchBeginTrack(result.job, context, { autoOpen: true });
      showToast(`已开始 AI批量求解（${result.job?.result?.total ?? plan.missing} 题）`);
    } catch (error) {
      st.busy = false;
      solveBatchRenderConfirm();
      const body = document.querySelector('#solve-batch-confirm #sb-confirm-body');
      if (body) body.insertAdjacentHTML('beforeend', `<div class="ai-prog-note is-bad">创建任务失败：${escapeHtml(String(error?.message ?? error))}</div>`);
      showToast(`创建任务失败：${error?.message ?? error}`);
    }
  }

  function solveBatchOpenForBank() {
    const ids = [...state.cart];
    if (ids.length === 0) { showToast('试题栏还是空的，先勾几道题'); return; }
    void solveBatchOpenConfirm({ scope: 'bank', itemIds: ids, name: `试题栏已选 ${ids.length} 题` });
  }

  function initSolveBatchDialog() {
    const dialog = $('#solve-batch-confirm');
    if (!dialog || dialog.dataset.sbBound === '1') return;
    dialog.dataset.sbBound = '1';
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (!solveBatchConfirm.busy) closeSolveBatchConfirm(); });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) { if (!solveBatchConfirm.busy) closeSolveBatchConfirm(); return; }
      if (event.target.closest('[data-sb-confirm="cancel"]')) { if (!solveBatchConfirm.busy) closeSolveBatchConfirm(); return; }
      const concBtn = event.target.closest('[data-sb-concurrency]');
      if (concBtn) {
        if (solveBatchConfirm.busy) return;
        const n = Number(concBtn.getAttribute('data-sb-concurrency'));
        if (SOLVE_BATCH_CONC_OPTIONS.includes(n)) {
          solveBatchConfirm.concurrency = n;
          saveSolveBatchConcurrency(n);
          solveBatchRenderConfirm();
          dialog.querySelector(`[data-sb-concurrency="${n}"]`)?.focus();
        }
        return;
      }
      if (event.target.closest('#sb-confirm-start')) { void solveBatchConfirmStart(); }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 全局任务进度跟踪器（assets/job-tracker.js）· 来源驱动注册            */
  /* 同步注册：必须早于 DOMContentLoaded 后的恢复流程；驱动负责刷新/重进  */
  /* 后的「查看结果」跳转、恢复任务的收尾同步。                            */
  /* ------------------------------------------------------------------ */

  function setupJobTracker() {
    if (!JOB) return;
    try { JOB.setToast(showToast); } catch { /* ignore */ }
    const onJudgeSpace = () => state.space === 'judge';

    JOB.registerSource('solve-batch', {
      renderBody(task) { return solveBatchBodyHtml(task); },
      bodyKey(task) { return solveBatchBodyKey(task); },
      footer(task) { return solveBatchFooter(task); },
      action(action, task) { if (action === 'retry-failed') void solveBatchRetryFailed(task); },
      onSettled(task) { void solveBatchAfterSettled(task); }
    });

    JOB.registerSource('intake', {
      autoClose(task) { return Boolean(task.job?.batchId || task.context?.batchId); },
      restoreSync(task) {
        if (task.settled) return;
        fastState.busy = true;
        fastState.job = { ...(task.job || {}), id: task.id || task.job?.id || '' };
        try { fastSyncRecognizeControls(); } catch { /* ignore */ }
      },
      onSettled(task) {
        if (task.status === 'done' || task.status === 'partial') fastFinishIntake(task.job || { batchId: task.context?.batchId || '' });
        else if (task.status === 'cancelled') fastCancelIntake();
        else fastFailIntake(task.job, task);
      },
      viewResult(task) { fastViewIntakeResult(task); }
    });

    JOB.registerSource('quick-ocr', {
      autoClose: true,
      viewResult(task) { quickViewOcrResult(task); }
    });
    JOB.registerSource('quick-ocr-format', {
      autoClose: true,
      onSettled(task) { if (task.status === 'done' || task.status === 'partial') quickApplyOcrFormatDone(task.job); },
      viewResult(task) { quickViewOcrFormatResult(task); }
    });
    JOB.registerSource('quick-format', {
      autoClose: true,
      onSettled(task) { if (task.status === 'done' || task.status === 'partial') quickApplyFormatDone(task.job); },
      viewResult(task) { quickViewFormatResult(task); }
    });

    JOB.registerSource('solve', {
      autoClose: autoCloseWorkbenchSolve,
      onSettled(task) {
        const itemId = task.context?.bankId || '';
        if ((task.status === 'done' || task.status === 'partial') && itemId && workbenchState.selectedId === itemId && !workbenchState.solve.busy) {
          workbenchState.solve = { ...workbenchState.solve, busy: false, status: 'done', taskId: task.id, result: task.job?.result ?? null, error: '' };
          try { updateWorkbenchSolveButton(); renderWorkbenchSolve(); } catch { /* ignore */ }
        }
      },
      viewResult(task) { void workbenchViewSolveResult(task); }
    });

    JOB.registerSource('judge-key', {
      autoClose(task) { return !task.group; },
      onSettled(task) {
        if (!onJudgeSpace() || !judgeKeysState.ids.includes(task.context?.bankId || '')) return;
        void judgeKeysLoad();
      },
      viewResult(task) { judgeViewKeySolveResult(task); }
    });
    JOB.registerSource('judge-grade', {
      autoClose: true,
      onSettled(task) { if (onJudgeSpace()) void judgeViewGradeResult(task); },
      viewResult(task) { void judgeViewGradeResult(task); }
    });
    JOB.registerSource('judge-scan', {
      autoClose: true,
      restoreSync(task) {
        if (task.settled) return;
        const key = task.context?.scanKey || task.id;
        if (judgeUploadState.key === key && task.job) {
          judgeUploadState.scan = { ...(judgeUploadState.scan || {}), ...task.job };
          try { renderUploadStatus(); } catch { /* ignore */ }
        }
      },
      onSettled(task) {
        const key = task.context?.scanKey || task.id;
        if (judgeUploadState.key === key) void judgeScanSettled(key, task.job);
      },
      viewResult(task) { void judgeViewScanResult(task); }
    });
    JOB.registerSource('judge-runtime', {
      autoClose: true,
      persistWithoutId: true,
      poll: () => judgeRuntimePoll(),
      async restore() {
        try {
          const data = await apiJson(`${API_V2}/judge/scans/runtime`);
          const runtime = data.runtime || {};
          if (runtime.ready === true || runtime.status === 'ready') return { id: 'judge-runtime', status: 'done', stage: '扫描环境已就绪', percent: 100, finishedAt: new Date().toISOString() };
          if (runtime.status === 'failed') return { id: 'judge-runtime', status: 'failed', stage: '准备扫描环境', percent: 100, error: '扫描环境准备失败', finishedAt: new Date().toISOString() };
          if (runtime.status === 'running') return { id: 'judge-runtime', status: 'running', stage: '准备扫描环境', progress: { percent: 50, stage: '准备扫描环境' } };
          return null;
        } catch { return null; }
      },
      onSettled(task) {
        if (task.status === 'done' || task.status === 'partial') {
          const btn = $('#judge-upload-runtime'); if (btn) { btn.hidden = true; btn.disabled = false; btn.textContent = '准备扫描环境'; }
          const box = $('#judge-upload-status');
          if (box) { box.className = 'judge-upload-status is-done'; box.textContent = '扫描环境已就绪。'; }
        }
      },
      viewResult() {
        judgeOpenSpaceBestEffort();
        const btn = $('#judge-upload-runtime'); if (btn) btn.hidden = false;
      }
    });
  }

  // 同步注册（脚本执行期即完成，早于 RESTORE 启动）
  setupJobTracker();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();

/* ============================================================
   顶栏「更多」菜单：开合 / 外部点击关闭 / ESC 关闭
   独立增强脚本，不改动上方任何既有逻辑与选择器
   ============================================================ */
(function () {
  'use strict';
  const toggle = document.getElementById('more-toggle');
  const menu = document.getElementById('more-menu');
  if (!toggle || !menu) return;
  const setOpen = (open) => {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.classList.toggle('is-open', open);
  };
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(menu.hidden);
  });
  document.addEventListener('click', (event) => {
    if (menu.hidden) return;
    if (event.target.closest('#more-toggle')) return;
    if (event.target.closest('#more-menu')) {
      if (event.target.closest('[data-space],[data-storage-open],[data-jobs-open]')) setOpen(false);
      return;
    }
    setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });
})();

/* ============================================================
   题库目录抽屉：开合 / 遮罩 / ESC / 关闭复位焦点 / 换视图自动收起
   独立增强脚本，不改动上方任何既有筛选与树渲染逻辑
   ============================================================ */
(function () {
  'use strict';
  const toggle = document.getElementById('bank-tree-toggle');
  const aside = document.getElementById('bank-tree-aside');
  const scrim = document.getElementById('bank-tree-scrim');
  const closeBtn = document.getElementById('bank-tree-close');
  if (!toggle || !aside) return;

  const isOpen = () => aside.classList.contains('is-open');
  const setOpen = (open, restoreFocus) => {
    aside.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (scrim) scrim.hidden = !open;
    if (open) {
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    } else if (restoreFocus) {
      toggle.focus({ preventScroll: true });
    }
  };

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(!isOpen(), false);
  });
  if (closeBtn) closeBtn.addEventListener('click', () => setOpen(false, true));
  if (scrim) scrim.addEventListener('click', () => setOpen(false, true));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) setOpen(false, true);
  });

  // 切换到其它视图时自动收起，避免抽屉悬浮在别的页面
  const view = aside.closest('.view');
  if (view) {
    new MutationObserver(() => {
      if (view.hidden && isOpen()) setOpen(false, false);
    }).observe(view, { attributes: true, attributeFilter: ['hidden'] });
  }

  // 窄屏选中树节点后自动收起，立即回到题目列表
  const treeBody = document.getElementById('filter-tree-body');
  if (treeBody) {
    treeBody.addEventListener('click', (event) => {
      if (!isOpen()) return;
      if (!event.target.closest('.filter-tree-label, .filter-tree-top-label')) return;
      if (window.matchMedia('(max-width: 980px)').matches) {
        window.setTimeout(() => setOpen(false, false), 160);
      }
    });
  }
})();

/* ============================================================
   精品卷 · 详情底部抽屉：遮罩显隐跟随既有 .is-open；点遮罩等同收起详情；
   打开时焦点进入抽屉（关闭由既有 closePaperDetail 负责复位到书封）
   只消费既有 DOM 与状态类，不改动上方任何渲染与业务逻辑
   ============================================================ */
(function () {
  'use strict';
  const pane = document.getElementById('pg-detail-pane');
  const detailScrim = document.getElementById('pg-detail-scrim');
  if (!pane || !detailScrim) return;
  const backBtn = () => pane.querySelector('[data-pg-action="back"]');
  if (!pane.hasAttribute('tabindex')) pane.setAttribute('tabindex', '-1');
  let wasOpen = false;
  const sync = () => {
    const open = pane.classList.contains('is-open');
    detailScrim.hidden = !open;
    if (open && !wasOpen) pane.focus({ preventScroll: true });
    wasOpen = open;
  };
  new MutationObserver(sync).observe(pane, { attributes: true, attributeFilter: ['class'] });
  sync();
  detailScrim.addEventListener('click', () => {
    const target = backBtn();
    if (target) target.click(); else pane.classList.remove('is-open');
  });
})();

/* ============================================================================
   入库 · 待确认暂存抽屉（右侧）：aria-expanded 同步 / 焦点进抽屉 / 关闭回触发按钮 /
   离开入库视图自动收起。不改任何既有函数与 ID，仅观察 #staging-drawer 的 hidden。
   ============================================================================ */
(() => {
  const mask = document.getElementById('staging-drawer');
  const toggle = document.getElementById('staging-drawer-open');
  if (!mask || !toggle) return;
  const view = document.querySelector('.view[data-view="manage"]');
  const closeBtn = document.getElementById('staging-drawer-close');
  const isOpen = () => !mask.hidden;
  let restoreOnClose = false;

  // 只有用户主动关闭（✕ / 点遮罩 / ESC）才把焦点还回触发按钮；
  // 点批次进入编辑框或切视图自动收起时，不抢编辑框 / 跳转后的焦点。
  mask.addEventListener('click', (event) => {
    const onMask = event.target === mask;
    const onClose = Boolean(event.target.closest?.('#staging-drawer-close'));
    if (onMask || onClose) restoreOnClose = true;
  }, true);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) restoreOnClose = true;
  }, true);

  new MutationObserver(() => {
    const open = isOpen();
    const was = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(open));
    if (open && !was) {
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    } else if (!open && was) {
      const shouldRestore = restoreOnClose;
      restoreOnClose = false;
      if (shouldRestore) toggle.focus({ preventScroll: true });
    }
  }).observe(mask, { attributes: true, attributeFilter: ['hidden'] });

  // 离开入库视图（切到首页 / 题库 / 精品卷等）时自动收起，下次进入保持干净
  if (view) {
    new MutationObserver(() => {
      if (view.hidden && !mask.hidden) {
        restoreOnClose = false;
        mask.hidden = true;
        document.body.classList.remove('staging-drawer-open');
      }
    }).observe(view, { attributes: true, attributeFilter: ['hidden'] });
  }
})();
