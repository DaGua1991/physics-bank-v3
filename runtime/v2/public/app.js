/* ============================================================
   物理题库 v2 · 界面交互
   说明：当前为界面预览版，题目 / 统计 / 识别结果为演示数据；
   与 DSH 宿主的路由接入点集中标注在文件末尾。
   ============================================================ */

'use strict';

(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const SPACES = { home: '首页', bank: '组卷', inbox: '收集箱', intake: '入库', tools: '工具箱', settings: '设置' };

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

  const ICON = (id) => `<svg class="icon"><use href="#i-${id}"></use></svg>`;

  const QUEUE = [
    { name: 'IMG_2043.HEIC', meta: '2 题 · 3 分钟前', type: 'image' },
    { name: '2024-湖南-压轴.png', meta: '1 题 · 12 分钟前', type: 'image' },
    { name: 'tex-import-03.tex', meta: '4 题 · 1 小时前', type: 'tex' },
    { name: '实验题截图.png', meta: '1 题 · 昨天', type: 'image' },
    { name: '模拟卷A.pdf', meta: '6 题 · 昨天', type: 'file' },
    { name: '2023-全国甲-变压器.png', meta: '1 题 · 昨天', type: 'image' },
    { name: '光学错题.jpg', meta: '2 题 · 2 天前', type: 'image' },
    { name: '校本-近代物理.tex', meta: '3 题 · 2 天前', type: 'tex' }
  ];

  const SAMPLE_TEX = String.raw`\begin{djyproblem}[选择题]
关于电场强度与电势，下列说法正确的是（　　）
\begin{enumerate}[label=\Alph*.]
  \item 电场强度为零的点，电势一定为零
  \item 电势为零的点，电场强度一定为零
  \item 沿电场线方向，电势逐渐降低
  \item 电场强度大的地方，电势一定高
\end{enumerate}
\end{djyproblem}

\begin{djyproblem}[计算题]
如图，理想变压器原、副线圈匝数比为 $10:1$，原线圈接
$u=220\sqrt{2}\sin100\pi t\ (\mathrm{V})$ 的交流电源。求副线圈
两端电压的有效值。
\end{djyproblem}`;

  const state = {
    space: 'home',
    scene: 'ocean',
    cart: new Set(),
    cartData: new Map(),
    drawerOpen: false,
    drawerTab: 'cart',
    inboxTab: 'manual',
    queueTotal: QUEUE.length,
    filters: { type: 'all', diff: new Set(), stage: new Set(), source: new Set(), kind: new Set(), review: new Set(), knowledge: new Set(), search: '' },
    showAnswers: false,
    bank: {
      items: [],
      texts: {},
      facets: null,
      total: 0,
      page: 1,
      pages: 1,
      pageSize: 10,
      loading: false,
      error: null,
      textsError: null,
      requestId: 0
    },
    paletteOpen: false,
    pendingFiles: []
  };

  let toastTimer = 0;
  let closeTimer = 0;
  let manualPreviewUrls = [];
  let dragCartId = null;
  let dashboardStats = null;
  const CART_STORAGE_KEY = 'physics-bank-v2.cart.v1';
  let trayPreviewId = '';
  let trayPreviewPoint = { x: 0, y: 0 };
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

  function showToast(text) {
    const toast = $('#toast');
    if (!toast) return;
    $('#toast-text').textContent = text;
    toast.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-show'), 2600);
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
    if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    let response;
    try {
      response = await fetch(pathname, init);
    } catch (error) {
      return { ok: false, code: 'network', message: `请求失败：${error?.message ?? error}` };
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
      return {
        ok: false,
        code: payload?.code ?? `http-${response.status}`,
        message: payload?.message ?? (stale
          ? `HTTP ${response.status}：宿主没有 ${path}，插件可能还是旧版，重启 DSH 后再试`
          : `HTTP ${response.status}`)
      };
    }
    if (payload === null || typeof payload !== 'object') {
      return { ok: false, code: 'empty-response', message: '宿主返回了空响应' };
    }
    return payload;
  }

  function apiJson(pathname, options = {}) {
    const next = { ...options };
    if (next.body !== undefined && next.body !== null && typeof next.body === 'object'
      && SESSION_ID !== '' && next.body.sessionId === undefined) {
      next.body = { ...next.body, sessionId: SESSION_ID };
    }
    return requestJson(withSession(pathname), next);
  }

  function buildProject(body) {
    return apiJson(`${API_PREFIX}/build`, { method: 'POST', body });
  }

  function apiV2(pathname, options) {
    return requestJson(pathname.startsWith('/') ? pathname : `/${pathname}`, options);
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
    void (async () => {
      try {
        const response = await fetch('/physics-bank-v2/prefs', { cache: 'no-store' });
        const data = await response.json();
        if (data?.ok === true && SCENES[data.scene]) applyScene(data.scene, false);
      } catch { /* 静态预览没有宿主 */ }
    })();
  }

  /* ------------------------------------------------------------------ */
  /* 导航                                                               */
  /* ------------------------------------------------------------------ */

  function navigate(space, options = {}) {
    const next = SPACES[space] ? space : 'home';
    state.space = next;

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
    syncCartUI();

    if (next === 'inbox') initCollect();
    if (next === 'intake') {
      window.setTimeout(() => { if (intake.natural) intakeFitSource(); }, 80);
    }

    if (next === 'settings') {
      refreshEnvironment({ silent: true });
      refreshOllama({ silent: true });
      loadExternalProviders({ silent: true });
    } else {
      closeExternalForm();
    }

    if (!options.fromHash) {
      const hash = `#/${next}`;
      if (window.location.hash !== hash) window.location.hash = hash;
    }
  }

  function setInboxTab(tab) {
    const next = tab === 'tex' ? 'tex' : 'manual';
    state.inboxTab = next;

    $$('[data-inbox-tab]').forEach((button) => {
      if (button.closest('.quick')) return;
      const active = button.dataset.inboxTab === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });

    $$('[data-inbox-panel]').forEach((panel) => { panel.hidden = panel.dataset.inboxPanel !== next; });
    if (next === 'tex') initTex();
    if (next === 'manual') refreshCollectInbox({ force: true });
  }

  function parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [space] = raw.split('/').filter(Boolean);
    return SPACES[space] ? space : 'home';
  }

  /* ------------------------------------------------------------------ */
  /* 时钟                                                               */
  /* ------------------------------------------------------------------ */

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

  function figureUrl(item, entry) {
    const params = new URLSearchParams({ scope: 'bank', path: `${item.id}/${entry.file}` });
    if (SESSION_ID !== '') params.set('sessionId', SESSION_ID);
    return `${API_PREFIX}/asset?${params.toString()}`;
  }

  function renderMathHtml(source, display = false) {
    const text = String(source ?? '').trim();
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        return window.katex.renderToString(text, {
          displayMode: display,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
          output: 'html'
        });
      } catch { /* 退回纯文本 */ }
    }
    return `<code class="q-math-fallback">${escapeHtml(text)}</code>`;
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
    return html;
  }

  function renderMarkdownBlocks(source) {
    const blocks = String(source ?? '').split(/\n{2,}/);
    return blocks.map((block) => {
      const text = block.trim();
      if (text === '') return '';

      const display = /^\$\$([\s\S]*)\$\$$/.exec(text);
      if (display !== null) {
        return `<div class="q-math-display">${renderMathHtml(display[1], true)}</div>`;
      }

      const lines = text.split('\n');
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

  function renderFigure(item, entry, order, inline) {
    const url = figureUrl(item, entry);
    const width = Number(entry.widthCm);
    const style = Number.isFinite(width) && width > 0 ? ` style="width:${width}cm;max-width:100%"` : '';
    return `<a class="q-fig${inline ? ' q-fig--inline' : ''}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" title="图 ${order + 1}${Number.isFinite(width) ? ` · ${width}cm` : ''}"><img src="${escapeHtml(url)}" alt="图 ${order + 1}" loading="lazy"${style}></a>`;
  }

  function renderWithFigures(source, item) {
    const figs = figuresOfItem(item);
    const parts = String(source ?? '').split(/［图 (\d+)］/);
    let html = '';
    for (let index = 0; index < parts.length; index += 1) {
      if (index % 2 === 0) {
        html += renderMarkdownBlocks(parts[index]);
        continue;
      }
      const order = Number(parts[index]) - 1;
      const entry = figs[order];
      html += entry === undefined
        ? `<span class="q-chip q-chip--bad">图 ${order + 1} 缺失</span>`
        : renderFigure(item, entry, order, true);
    }
    return html;
  }

  function renderQuestionBody(item, overrideTex = null) {
    const raw = typeof overrideTex === 'string' ? overrideTex : state.bank.texts[item.id];
    if (typeof raw !== 'string') {
      return `<div class="q-card-excerpt">${escapeHtml(item.excerpt || '（片段为空）')}</div>`;
    }
    let markdown = '';
    try {
      markdown = window.GuaMarkdown?.toMarkdown(raw, { answers: state.showAnswers }) ?? '';
    } catch {
      markdown = '';
    }
    if (markdown.trim() === '') {
      return `<div class="q-card-excerpt">${escapeHtml(item.excerpt || '（片段为空）')}</div>`;
    }

    const blocks = markdown.split(/\n{2,}/);
    const optionBlocks = blocks.filter((block) => /^\s*[A-HＡ-Ｈ][．.、)）]/.test(block));
    const useOptions = optionBlocks.length >= 2;
    const headBlocks = useOptions ? blocks.filter((block) => !optionBlocks.includes(block)) : blocks;

    let html = `<div class="q-card-body">${renderWithFigures(headBlocks.join('\n\n'), item)}`;
    if (useOptions) {
      for (const option of optionBlocks) {
        html += `<div class="q-card-option">${renderWithFigures(option, item)}</div>`;
      }
    }
    html += '</div>';

    const figs = figuresOfItem(item);
    if (figs.length > 0 && !/［图 \d+］/.test(markdown)) {
      html += `<div class="q-card-figs">${figs.map((entry, order) => renderFigure(item, entry, order, false)).join('')}</div>`;
    }
    return html;
  }

  function renderChip(text, className = '', title = '') {
    const titleAttr = title === '' ? '' : ` title="${escapeHtml(title)}"`;
    return `<span class="q-chip${className === '' ? '' : ` ${className}`}"${titleAttr}>${escapeHtml(text)}</span>`;
  }

  function renderQuestionChips(item) {
    const chips = [];
    if (item.track) chips.push(renderChip(item.track, 'q-chip--track'));
    if (item.kind) chips.push(renderChip(item.kind));
    if (item.difficulty !== null && item.difficulty !== undefined) {
      chips.push(renderChip(`难度 ${item.difficulty}`, '', '难度（语义随轨道解释）'));
    }
    if (item.review) {
      chips.push(renderChip(item.review, item.review === '待订正' ? 'q-chip--bad' : '', item.reviewNote || ''));
    }
    if (item.type) chips.push(renderChip(item.type));
    for (const tag of Array.isArray(item.tags) ? item.tags : []) chips.push(renderChip(tag));
    const figures = figuresOfItem(item);
    if (figures.length > 0) chips.push(renderChip(`图 ${figures.length}`));
    return chips.join('');
  }

  function shortOf(item) {
    const text = String(item?.excerpt ?? '').replace(/\s+/g, ' ').trim();
    if (text === '') return String(item?.id ?? '未命名题目');
    return text.length > 42 ? `${text.slice(0, 42)}…` : text;
  }

  function renderQuestionCard(item) {
    const selected = state.cart.has(item.id);
    const order = selected ? [...state.cart].indexOf(item.id) + 1 : 0;
    return `
      <article class="q-card${selected ? ' is-selected' : ''}" data-id="${escapeHtml(item.id)}">
        <label class="q-check" aria-label="选择 ${escapeHtml(item.id)}">
          <input type="checkbox" data-select="${escapeHtml(item.id)}"${selected ? ' checked' : ''}>
          <span class="box"></span>
        </label>
        ${order === 0 ? '' : `<span class="q-card-order" title="在试题栏里排第 ${order} 位">${order}</span>`}
        <div class="q-card-main">
          <div class="q-card-head">
            <span class="q-card-id">${escapeHtml(item.id)}</span>
            ${renderQuestionChips(item)}
          </div>
          ${renderQuestionBody(item)}
          ${item.source ? `<div class="q-card-source">来源：${escapeHtml(item.source)}</div>` : ''}
          <div class="q-card-tools"><button class="q-edit" type="button" data-edit-meta="${escapeHtml(item.id)}" title="只改元数据，不动题目片段">${ICON('pen')}编辑元数据</button></div>
        </div>
      </article>`;
  }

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
    const value = (id) => intakeEl(id)?.value ?? '';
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
      knowledge: metaEdit.meta.knowledge ?? []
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
      knowledge: Array.isArray(item.knowledge) ? item.knowledge.map((point) => ({ ...point })) : []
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
    showToast(`已保存元数据 · ${id}（题目片段未动）`);
  }

  function renderTypeButtons(facets) {
    const holder = $('#bank-type');
    if (!holder) return;
    const types = Array.isArray(facets?.type) ? facets.type : [];
    const options = [{ value: 'all', label: '全部' }, ...types.map((entry) => ({ value: entry.value, label: entry.value }))];
    holder.innerHTML = options.map((option) => `<button class="${state.filters.type === option.value ? 'is-active' : ''}" type="button" data-type="${escapeHtml(option.value)}">${escapeHtml(option.label)}</button>`).join('');
  }

  function filterOption(name, value, label, count, title, checked) {
    return `<label class="filter-check" title="${escapeHtml(title)}"><input type="checkbox" name="${name}" value="${escapeHtml(value)}"${checked ? ' checked' : ''}><span class="box"></span><span class="filter-label">${escapeHtml(label)}</span><em>${formatNumber(count)}</em></label>`;
  }

  function renderFilterFacets(facets) {
    const diff = Array.isArray(facets?.difficulty) ? facets.difficulty : [];
    const source = Array.isArray(facets?.source) ? facets.source : [];
    const knowledge = Array.isArray(facets?.knowledge) ? facets.knowledge : [];

    const diffHolder = $('#filter-diff');
    if (diffHolder) {
      diffHolder.innerHTML = diff.length === 0
        ? '<p class="filter-empty">暂无难度字段</p>'
        : diff.map((entry) => filterOption('diff', entry.value, `难度 ${entry.value}`, entry.count, `难度 ${entry.value}`, state.filters.diff.has(entry.value))).join('');
    }

    const stageHolder = $('#filter-stage');
    if (stageHolder) {
      const stage = Array.isArray(facets?.stage) ? facets.stage : [];
      stageHolder.innerHTML = stage.length === 0
        ? '<p class="filter-empty">暂无阶段</p>'
        : stage.map((entry) => filterOption('stage', entry.value, entry.value, entry.count, entry.value, state.filters.stage.has(entry.value))).join('');
    }

    const sourceHolder = $('#filter-source');
    if (sourceHolder) {
      const selected = [...state.filters.source];
      const visible = source.slice(0, 8);
      for (const value of selected) {
        if (!visible.some((entry) => entry.value === value)) {
          const found = source.find((entry) => entry.value === value);
          if (found) visible.push(found);
        }
      }
      sourceHolder.innerHTML = visible.length === 0
        ? '<p class="filter-empty">暂无来源</p>'
        : visible.map((entry) => filterOption('source', entry.value, entry.value, entry.count, entry.value, state.filters.source.has(entry.value))).join('');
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

    const knowledgeHolder = $('#filter-knowledge');
    if (knowledgeHolder) {
      const selected = [...state.filters.knowledge];
      const visible = knowledge.slice(0, 8);
      for (const value of selected) {
        if (!visible.some((entry) => entry.value === value)) {
          const found = knowledge.find((entry) => entry.value === value);
          if (found) visible.push(found);
        }
      }
      knowledgeHolder.innerHTML = visible.length === 0
        ? '<p class="filter-empty">暂无知识点</p>'
        : visible.map((entry) => {
          const title = Array.isArray(entry.path) && entry.path.length > 0 ? entry.path.join(' / ') : entry.label;
          return filterOption('knowledge', entry.value, entry.label, entry.count, title, state.filters.knowledge.has(entry.value));
        }).join('');
    }

    renderTypeButtons(facets);
  }

  function bankQuery() {
    const filters = state.filters;
    const params = new URLSearchParams();
    if (filters.search.trim() !== '') params.set('q', filters.search.trim());
    if (filters.type !== 'all') params.set('types', filters.type);
    if (filters.diff.size > 0) params.set('difficulties', [...filters.diff].join(','));
    if (filters.stage.size > 0) params.set('stages', [...filters.stage].join(','));
    if (filters.source.size > 0) params.set('sources', [...filters.source].join(','));
    if (filters.kind.size > 0) params.set('kinds', [...filters.kind].join(','));
    if (filters.review.size > 0) params.set('reviews', [...filters.review].join(','));
    if (filters.knowledge.size > 0) params.set('knowledge', [...filters.knowledge].join(','));
    params.set('page', String(state.bank.page));
    params.set('pageSize', String(state.bank.pageSize));
    return params.toString();
  }

  function renderPager() {
    const info = $('#bank-pager-info');
    const holder = $('#bank-pager-btns');
    if (!info || !holder) return;
    const bank = state.bank;
    const size = $('#bank-page-size');
    if (size && size.value !== String(bank.pageSize)) size.value = String(bank.pageSize);
    info.textContent = bank.loading
      ? '正在读取…'
      : (bank.error ? '读取失败' : `共 ${formatNumber(bank.total)} 题 · 第 ${bank.page}/${bank.pages} 页 · 每页 ${bank.pageSize} 题`);

    if (bank.loading || bank.error || bank.pages <= 1) {
      holder.innerHTML = '';
      return;
    }

    const pages = new Set([1, bank.pages, bank.page, bank.page - 1, bank.page + 1, bank.page - 2, bank.page + 2]);
    const ordered = [...pages].filter((page) => page >= 1 && page <= bank.pages).sort((a, b) => a - b);
    const buttons = [`<button type="button" data-page="${bank.page - 1}"${bank.page <= 1 ? ' disabled' : ''}>‹</button>`];
    let previous = 0;
    for (const page of ordered) {
      if (previous !== 0 && page - previous > 1) buttons.push('<span>…</span>');
      buttons.push(`<button type="button" data-page="${page}" class="${page === bank.page ? 'is-active' : ''}">${page}</button>`);
      previous = page;
    }
    buttons.push(`<button type="button" data-page="${bank.page + 1}"${bank.page >= bank.pages ? ' disabled' : ''}>›</button>`);
    holder.innerHTML = buttons.join('');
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
      list.innerHTML = `<div class="bank-empty">${ICON('search')}<strong>没有匹配的题目</strong><p>换个关键词，或重置左侧筛选。</p></div>`;
    } else {
      list.innerHTML = bank.items.map(renderQuestionCard).join('');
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
      const selectedCount = bank.items.filter((item) => state.cart.has(item.id)).length;
      selectAll.checked = bank.items.length > 0 && selectedCount === bank.items.length;
      selectAll.indeterminate = selectedCount > 0 && selectedCount < bank.items.length;
      selectAll.disabled = bank.items.length === 0;
    }

    if (!bank.loading && !bank.error) applyTotal(bank.total);
    renderPager();
  }

  async function loadBank() {
    const bank = state.bank;
    const token = ++bank.requestId;
    bank.loading = true;
    bank.error = null;
    bank.textsError = null;
    renderBank();

    const result = await apiJson(`${API_PREFIX}/items?${bankQuery()}`);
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
    bank.total = Number(result.total) || 0;
    bank.page = Number(result.page) || 1;
    bank.pages = Number(result.pages) || 1;
    if (result.facets && typeof result.facets === 'object') bank.facets = result.facets;
    if (bank.facets) renderFilterFacets(bank.facets);
    bank.texts = {};
    const renderAssetsReady = Boolean(window.GuaMarkdown && window.katex);
    if (!renderAssetsReady) bank.textsError = '题卡渲染资源未加载，重启 DSH 后生效';
    renderBank();

    const ids = bank.items.map((item) => item.id);
    if (ids.length === 0) return;
    const texts = await apiJson(`${API_PREFIX}/item-texts`, { method: 'POST', body: { ids } });
    if (token !== bank.requestId) return;
    if (texts.ok === true) {
      bank.texts = texts.texts && typeof texts.texts === 'object' ? texts.texts : {};
      if (renderAssetsReady) bank.textsError = null;
    } else {
      bank.texts = {};
      bank.textsError = texts.message || '题卡原文取不到';
    }
    renderBank();
  }

  function toggleCart(id, force) {
    const exists = state.cart.has(id);
    const add = typeof force === 'boolean' ? force : !exists;
    const before = state.cart.size;
    const item = state.bank.items.find((entry) => entry.id === id) ?? state.cartData.get(id) ?? null;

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

    renderBank();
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
    renderBank();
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
    state.cart.clear();
    state.cartData.clear();
    writeCart();
    renderBank();
    syncCartUI();
    showToast('试题栏已清空');
  }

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

    list.innerHTML = items.map((item, index) => `
      <article class="cart-item" draggable="true" data-cart-id="${escapeHtml(item.id)}" title="拖动可排序；顺序就是导出顺序">
        <span class="cart-index">${String(index + 1).padStart(2, '0')}</span>
        <div class="cart-main">
          <strong>${escapeHtml(shortOf(item))}</strong>
          <div class="cart-sub"><span class="tag tag--type">${escapeHtml(item.type || '题目')}</span>${item.difficulty ? `<span class="tag tag--diff">难度 ${escapeHtml(item.difficulty)}</span>` : ''}<span>${escapeHtml(item.source || item.id)}</span></div>
        </div>
        <div class="cart-ops">
          <button type="button" data-move="-1" data-cart-move="${escapeHtml(item.id)}" aria-label="上移" title="上移一位"${index === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" data-move="1" data-cart-move="${escapeHtml(item.id)}" aria-label="下移" title="下移一位"${index === items.length - 1 ? ' disabled' : ''}>↓</button>
          <button class="cart-remove" type="button" data-remove="${escapeHtml(item.id)}" aria-label="移出 ${escapeHtml(item.id)}" title="移出试题栏">${ICON('x')}</button>
        </div>
      </article>`).join('');
  }

  function syncCartUI() {
    const count = state.cart.size;

    ['cart-count', 'drawer-cart-count', 'cart-launcher-count'].forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.textContent = String(count);
    });

    const total = $('#cart-total-count');
    if (total) total.textContent = String(count);

    const exportCount = $('#export-count');
    if (exportCount) exportCount.textContent = `${count} 题`;
    const exportRun = $('#export-run');
    if (exportRun) exportRun.disabled = count === 0;
    const sortId = $('#tray-sort-id');
    if (sortId) sortId.disabled = count < 2;
    const reverse = $('#tray-reverse');
    if (reverse) reverse.disabled = count < 2;

    renderCart();

    const launcher = $('#cart-launcher');
    if (launcher) launcher.classList.toggle('is-hidden', state.space !== 'bank' || state.drawerOpen || count === 0);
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

  function trayPreviewHtml(id) {
    const item = state.cartData.get(id) ?? { id };
    const text = state.bank.texts[id];
    const head = `<div class="tray-preview-head"><span class="q-card-id">${escapeHtml(id)}</span><span>题卡预览 · 悬停显示，移开即收</span></div>`;
    if (typeof text !== 'string') {
      return `${head}<div class="tray-preview-body"><p class="tray-preview-empty">正在取这题的原文…${item.excerpt ? `<br>${escapeHtml(String(item.excerpt).slice(0, 120))}…` : ''}</p></div>`;
    }
    const meta = `<div class="q-card-head"><span class="q-card-id">${escapeHtml(item.id ?? id)}</span>${renderQuestionChips(item)}</div>`;
    const source = item.source ? `<div class="q-card-source">来源：${escapeHtml(item.source)}</div>` : '';
    return `${head}<div class="tray-preview-body"><div class="tray-preview-card">${meta}${renderQuestionBody(item)}${source}</div></div>`;
  }

  function placeTrayPreview(event) {
    const node = $('#tray-preview');
    if (!node || node.hidden) return;
    trayPreviewPoint = { x: event.clientX, y: event.clientY };
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    let left = event.clientX - width - 18;
    if (left < 12) left = event.clientX + 18;
    left = Math.min(Math.max(12, left), Math.max(12, window.innerWidth - width - 12));
    let top = event.clientY - 70;
    top = Math.min(Math.max(12, top), Math.max(12, window.innerHeight - Math.min(height, window.innerHeight - 24) - 12));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
  }

  function showTrayPreview(id, event) {
    const node = $('#tray-preview');
    if (!node || dragCartId !== null) return;
    trayPreviewId = id;
    node.innerHTML = trayPreviewHtml(id);
    node.hidden = false;
    placeTrayPreview(event);
    if (typeof state.bank.texts[id] !== 'string') {
      ensureItemText(id).then((text) => {
        if (text === undefined || trayPreviewId !== id) return;
        node.innerHTML = trayPreviewHtml(id);
        placeTrayPreview({ clientX: trayPreviewPoint.x, clientY: trayPreviewPoint.y });
      });
    }
  }

  function hideTrayPreview() {
    trayPreviewId = '';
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
    if (result.opened === true) parts.push('<div>已打开导出文件夹</div>');
    if (compile?.openError) parts.push(`<div class="export-log">打开文件夹失败：${escapeHtml(compile.openError)}</div>`);
    node.className = `export-result${compile !== null && compile.ok !== true ? ' is-error' : ''}`;
    node.innerHTML = parts.join('');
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
  /* 收集箱                                                             */
  /* ------------------------------------------------------------------ */

  function queueIcon(type) {
    if (type === 'tex') return ICON('tex');
    if (type === 'file') return ICON('file');
    return ICON('image');
  }

  function renderQueue() {
    const list = $('#queue-list');
    if (!list) return;
    list.innerHTML = QUEUE.slice(0, 10).map((item, index) => `
      <button class="queue-item" type="button" data-queue="${index}">
        <span class="queue-icon${item.type === 'tex' ? ' queue-icon--tex' : ''}">${queueIcon(item.type)}</span>
        <span class="queue-body"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.meta)}</small></span>
        <em>待入库</em>
      </button>`).join('');
  }

  function updateCounts() {
    const inboxCount = $('#nav-inbox-count');
    if (inboxCount) {
      inboxCount.textContent = String(dashboardStats ? dashboardStats.inbox : state.queueTotal);
      inboxCount.hidden = dashboardStats !== null && dashboardStats.inbox === 0;
    }

    const queueCount = $('#queue-count');
    if (queueCount) queueCount.textContent = String(state.queueTotal);

    const drafts = $$('.draft-item').length;
    const navIntake = $('#nav-intake-count');
    if (navIntake) {
      const pendingCount = dashboardStats && Number.isFinite(Number(dashboardStats.pendingDrafts))
        ? dashboardStats.pendingDrafts : drafts;
      navIntake.textContent = String(pendingCount);
      navIntake.hidden = dashboardStats !== null && pendingCount === 0;
    }

    const draftCount = $('#draft-count');
    if (draftCount) draftCount.textContent = String(drafts);

    const manualCount = $('.segmented--lg [data-inbox-tab="manual"] em');
    if (manualCount) manualCount.textContent = String(collectState.inbox.pending ?? collectState.inbox.items.length ?? 0);
    const texCount = $('.segmented--lg [data-inbox-tab="tex"] em');
    if (texCount) texCount.textContent = String(texState.scan?.files?.length ?? 0);
  }

  function addQueueItem(name, meta, type) {
    QUEUE.unshift({ name, meta, type });
    state.queueTotal = Math.max(state.queueTotal, QUEUE.length);
    renderQueue();
    updateCounts();
  }

  function previewFiles(files) {
    const drop = $('#manual-drop');
    if (!drop) return;

    state.pendingFiles = Array.from(files).filter((file) => file.type.startsWith('image/'));
    const hint = $('.drop-hint', drop);
    if (hint) hint.textContent = state.pendingFiles.length > 0
      ? `已选择 ${state.pendingFiles.length} 张 · 点击可重新选择`
      : 'PNG · JPG · HEIC · 最多 9 张';

    let list = $('.drop-preview-list', drop);
    if (!list) {
      list = document.createElement('div');
      list.className = 'drop-preview-list';
      drop.append(list);
    }

    manualPreviewUrls.forEach((url) => URL.revokeObjectURL(url));
    manualPreviewUrls = [];
    list.innerHTML = '';

    state.pendingFiles.slice(0, 5).forEach((file) => {
      const url = URL.createObjectURL(file);
      manualPreviewUrls.push(url);
      const holder = document.createElement('span');
      const image = document.createElement('img');
      image.src = url;
      image.alt = file.name;
      holder.append(image);
      list.append(holder);
    });
  }

  function handleFiles(files) {
    if (!files || files.length === 0) return;
    previewFiles(files);
    showToast(`已加入 ${Math.min(files.length, 9)} 张图片，等待识别`);
  }

  function runManual() {
    const button = $('#manual-run');
    const restore = setLoading(button, '识别中…');
    const file = state.pendingFiles[0];
    const fileName = file ? file.name : '粘贴的截图.png';

    window.setTimeout(() => {
      restore();
      const count = state.pendingFiles.length > 1 ? 3 : 2;
      const resultHead = $('#manual-result .result-head');
      if (resultHead) {
        const strong = $('strong', resultHead);
        const meta = $('div > span', resultHead);
        if (strong) strong.textContent = `识别到 ${count} 道题`;
        if (meta) meta.textContent = `${fileName} · 置信度 96% · ${(2.4 + Math.random() * 2).toFixed(1)}s`;
      }
      addQueueItem(fileName, `${count} 题 · 刚刚`, 'image');
      showToast(`识别完成 · ${count} 道题已进入待入库`);
    }, 1050);
  }

  function runTex() {
    const source = $('#tex-source');
    if (source && !source.value.trim()) {
      showToast('先粘贴一段 TeX，或点「填入示例」');
      source.focus();
      return;
    }

    const button = $('#tex-run');
    const restore = setLoading(button, '解析中…');
    window.setTimeout(() => {
      restore();
      const head = $('#tex-result .tex-result-head span');
      if (head) head.textContent = '3 个片段 · 2 个新增';
      addQueueItem('tex-import-04.tex', '3 题 · 刚刚', 'tex');
      showToast('解析完成 · 3 个片段，2 个新增');
    }, 1000);
  }

  /* ------------------------------------------------------------------ */
  /* 入库：真实草稿 / 原图 / 切图 / 预览 / 元数据 / 提交                 */
  /* ------------------------------------------------------------------ */

  const INTAKE_SAVE_MS = 760;
  const INTAKE_CROP_MS = 480;
  const INTAKE_PREVIEW_MS = 900;
  const INTAKE_SAMPLE = String.raw`\begin{djyproblem}
一个质量为 $m$ 的滑块从高 $h$ 处由静止滑下，斜面光滑，重力加速度为 $g$，则到达底端时的速度大小为\djykh{B}
\djyxx[4]{$ \sqrt{gh} $ }{$ \sqrt{2gh} $ }{$ 2\sqrt{gh} $ }{$ \frac{gh}{2} $ }
\end{djyproblem}`;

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

  function intakeMetaDefault() {
    return {
      board: '高中物理', type: '选择题', tags: [], source: '', knowledge: [],
      track: '', stage: '', difficulty: null, kind: '', review: '', reviewNote: '',
      answer: '', analysis: '', origin: {}
    };
  }

  const intake = {
    drafts: [],
    pending: [],
    draft: null,
    tex: '',
    title: '',
    meta: intakeMetaDefault(),
    figures: [],
    calibration: null,
    sourceUrl: null,
    natural: null,
    fitScale: 1,
    zoom: 1,
    mode: 'draw',
    calibrating: false,
    autoTrim: true,
    trimThreshold: 30,
    trimOnce: new Set(),
    activeSlot: null,
    saveState: 'idle',
    savedSig: '',
    saveTimer: 0,
    cropTimer: 0,
    cropSeq: 0,
    cropState: { phase: 'idle', message: '拖框即切图' },
    preview: null,
    previewState: 'idle',
    previewSeq: 0,
    previewScale: 1,
    autoPreview: false,
    autoPreviewTimer: 0,
    commitState: 'idle',
    committedId: null,
    notice: null,
    noticeError: false,
    openSeq: 0,
    ensuring: null,
    kpData: null,
    kpQuery: '',
    kpOpen: false,
    kpIndex: 0,
    suggestedPoints: [],
    similarHits: [],
    suggestionTimer: 0,
    figureDrag: null,
    sourceDrag: null,
    initialized: false
  };

  function intakeEl(id) {
    return document.getElementById(id);
  }

  function intakeNotice(message, error = false) {
    intake.notice = message;
    intake.noticeError = error === true;
    const node = intakeEl('intake-notice');
    if (!node) return;
    node.hidden = message === null || message === undefined || message === '';
    node.classList.toggle('is-error', intake.noticeError);
    node.textContent = message ?? '';
  }

  function intakeSetSave(state) {
    intake.saveState = state;
    const labels = { idle: '未建草稿', saving: '保存中…', saved: '已保存', error: '保存失败' };
    setText('intake-save-state', labels[state] ?? state);
  }

  function intakeSourceUrl(draft) {
    if (!draft) return null;
    if (draft.calibration?.deskewUrl) return draft.calibration.deskewUrl;
    if (draft.source?.kind === 'inbox' && typeof draft.source.name === 'string' && draft.source.name !== '') {
      const done = draft.committed !== null && draft.committed !== undefined;
      const relative = done ? `_done/${draft.source.name}` : draft.source.name;
      return `${API_PREFIX}/asset?scope=inbox&path=${encodeURIComponent(relative)}`;
    }
    if (draft.source?.hasImage === true) {
      return `${API_PREFIX}/asset?scope=drafts&path=${encodeURIComponent(`${draft.id}/source.png`)}&v=${encodeURIComponent(draft.source.imageVersion ?? '')}`;
    }
    return null;
  }

  function intakeFigureUrl(draft, slot) {
    if (!draft) return '';
    return `${API_PREFIX}/asset?scope=drafts&path=${encodeURIComponent(`${draft.id}/fig/q${slot}.png`)}&v=${encodeURIComponent(draft.updatedAt ?? '')}`;
  }

  function intakePlacements() {
    return window.PhysicsFigures?.PLACEMENTS ?? [
      { id: 'stemCenter', label: '题干后居中' },
      { id: 'endCenter', label: '题末居中' },
      { id: 'endFlushRight', label: '题末右对齐' }
    ];
  }

  function intakeTextWidthPx() {
    const configured = Number(intake.calibration?.textWidthPx);
    if (Number.isFinite(configured) && configured > 20) return configured;
    return intake.natural ? intake.natural.width * (15.6 / 17.6) : 0;
  }

  function intakeWidthCm(box) {
    const reference = intakeTextWidthPx();
    if (window.PhysicsFigures) return window.PhysicsFigures.figureWidthCm(box, reference);
    if (!reference || !box?.width) return 0;
    return Math.round(Math.min(15.6, Math.max(0.5, box.width * 15.6 / reference)) * 100) / 100;
  }

  function intakeRenderDraftBar() {
    const select = intakeEl('intake-draft-select');
    if (!select) return;
    const current = intake.draft;
    const pending = intake.pending;
    const currentMissing = current !== null && !pending.some((entry) => entry.id === current.id);
    const choices = currentMissing ? pending.concat([{ id: current.id, title: current.title, committed: current.committed }]) : pending;
    select.innerHTML = [
      `<option value="">${pending.length === 0 ? '（没有待整理草稿）' : (current === null ? '选择待整理草稿…' : (current.committed ? `✔ 已入库 ${current.title || current.id}` : '当前草稿'))}</option>`,
      ...choices.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.title || '（未命名）')} · ${escapeHtml(entry.id)}</option>`)
    ].join('');
    select.value = current?.id ?? '';
    setText('intake-pending-count', `待整理 ${pending.length} 份`);
    intakeRenderStatus();
  }

  function intakeRenderStatus() {
    const draft = intake.draft;
    const committed = intake.commitState === 'saved' ? intake.committedId : (draft?.committed?.id ?? null);
    setText('intake-draft-id', draft ? `${draft.id}${draft.source?.name ? ` · ${draft.source.name}` : ''}` : '还没有打开草稿');
    setText('intake-committed', committed ?? '');
    const chip = intakeEl('intake-committed');
    if (chip) chip.hidden = committed === null || committed === undefined || committed === '';
    const button = intakeEl('intake-commit');
    if (button) {
      const saving = intake.commitState === 'saving';
      button.disabled = draft === null || intake.tex.trim() === '' || saving;
      button.innerHTML = `${ICON('check')}${saving ? '入库中…' : (committed ? '再入库' : '入库')}`;
    }
    const nextQuestion = intakeEl('intake-next-question');
    if (nextQuestion) nextQuestion.hidden = committed === null || committed === undefined || committed === '';
    const frag = intakeEl('fragment-state');
    if (frag) {
      let state = { ok: false, hasEnvironment: false, outside: [] };
      try { state = window.GuaMarkdown?.checkFragment(intake.tex) ?? state; } catch { /* ignore */ }
      frag.textContent = state.ok ? '环境正常' : (state.hasEnvironment ? `环境外 ${state.outside.length} 行` : '缺 djyproblem');
      frag.className = `chip${state.ok ? ' chip--ok' : ' chip--bad'}`;
    }
  }

  function intakeRenderMetaForm() {
    const meta = intake.meta;
    const setValue = (id, value) => { const node = intakeEl(id); if (node) node.value = value ?? ''; };
    setValue('intake-title', intake.title);
    setValue('intake-board', meta.board);
    setValue('intake-type', meta.type);
    setValue('intake-tags', (meta.tags ?? []).join(', '));
    setValue('intake-source', meta.source);
    setValue('intake-review-note', meta.reviewNote);
    setValue('intake-answer', meta.answer);
    setValue('intake-analysis', meta.analysis);
    setValue('intake-track', meta.track ?? '');
    setValue('intake-difficulty', meta.difficulty === null || meta.difficulty === undefined ? '' : String(meta.difficulty));
    setValue('intake-kind', meta.kind ?? '');
    setValue('intake-review', meta.review ?? '');

    const stage = intakeEl('intake-stage');
    if (stage) {
      const options = INTAKE_STAGES[meta.track] ?? [];
      stage.innerHTML = ['<option value="">未标</option>', ...options.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join('');
      if (meta.stage && !options.includes(meta.stage)) stage.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(meta.stage)}">${escapeHtml(meta.stage)}</option>`);
      stage.value = meta.stage ?? '';
    }
    intakeRenderOrigin();
    intakeRenderKnowledgeChips();
  }

  function intakeRenderOrigin() {
    const holder = intakeEl('intake-origin');
    if (!holder) return;
    const fields = INTAKE_ORIGIN[intake.meta.track] ?? INTAKE_ORIGIN.default;
    const origin = intake.meta.origin ?? {};
    holder.innerHTML = fields.map(([key, label]) => `
      <label class="field">
        <span>${escapeHtml(label)}</span>
        <input type="text" data-origin-key="${escapeHtml(key)}" value="${escapeHtml(origin[key] ?? '')}" placeholder="${escapeHtml(label)}">
      </label>`).join('');
  }

  function intakeReadMeta() {
    const value = (id) => intakeEl(id)?.value ?? '';
    const difficulty = value('intake-difficulty');
    const origin = {};
    $$('#intake-origin [data-origin-key]').forEach((input) => {
      const key = input.dataset.originKey;
      if (key && input.value.trim() !== '') origin[key] = input.value.trim();
    });
    return {
      ...intake.meta,
      board: value('intake-board'),
      type: value('intake-type'),
      tags: value('intake-tags').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
      source: value('intake-source'),
      track: value('intake-track'),
      stage: value('intake-stage'),
      difficulty: difficulty === '' ? null : Number(difficulty),
      kind: value('intake-kind'),
      review: value('intake-review'),
      reviewNote: value('intake-review-note'),
      answer: value('intake-answer'),
      analysis: value('intake-analysis'),
      origin,
      knowledge: intake.meta.knowledge
    };
  }

  function intakeRenderKnowledgeChips() {
    const holder = intakeEl('intake-kp-chips');
    if (!holder) return;
    const points = Array.isArray(intake.meta.knowledge) ? intake.meta.knowledge : [];
    holder.innerHTML = points.map((point, index) => `
      <span class="kp-chip" title="${escapeHtml((point.path ?? []).join(' / '))}">
        ${escapeHtml(point.name ?? point.id ?? '')}
        <button type="button" data-kp-remove="${index}" aria-label="移除">×</button>
      </span>`).join('');
  }

  function intakeRenderFigures() {
    const list = intakeEl('figure-list');
    if (!list) return;
    setText('figure-count', intake.figures.length);
    if (intake.figures.length === 0) {
      list.innerHTML = '<p class="figure-empty">在原图上拖一个框，就把这一块切成题图。</p>';
      return;
    }
    const draft = intake.draft;
    list.innerHTML = intake.figures.map((item, index) => {
      const saved = draft?.figs?.[index];
      const thumb = saved && draft ? `<img class="figure-thumb" src="${escapeHtml(intakeFigureUrl(draft, index + 1))}" alt="题图 ${index + 1}" loading="lazy">` : '<span class="figure-thumb figure-thumb--pending">…</span>';
      return `
        <div class="figure-row${intake.activeSlot === index + 1 ? ' is-active' : ''}" data-figure-index="${index}">
          <span class="figure-no">${index + 1}</span>
          ${thumb}
          <div class="figure-meta">
            <div class="figure-line">
              <span>宽</span>
              <input type="number" min="0.5" max="15.6" step="0.1" value="${Number(item.widthCm) || 0}" data-figure-width="${index}" aria-label="题图宽度">
              <span>cm</span>
            </div>
            <div class="figure-line">
              <select data-figure-placement="${index}" aria-label="题图落位">
                ${intakePlacements().map((option) => `<option value="${option.id}"${item.placement === option.id ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}
              </select>
            </div>
            <div class="figure-actions">
              <button type="button" data-figure-move="-1" data-figure-action="${index}"${index === 0 ? ' disabled' : ''} title="上移">↑</button>
              <button type="button" data-figure-move="1" data-figure-action="${index}"${index === intake.figures.length - 1 ? ' disabled' : ''} title="下移">↓</button>
              <button type="button" data-figure-trim="${index}" title="再修剪一次白边">修剪</button>
              <button type="button" data-figure-remove="${index}" title="删除">✕</button>
            </div>
          </div>
        </div>`;
    }).join('');
    setText('calibration-note', intake.calibration?.textWidthPx
      ? `正文宽已标定：${Math.round(intake.calibration.textWidthPx)} px`
      : (intake.natural ? '正文宽按整页估算（未标定）' : '正文宽未知'));
    const clearCal = intakeEl('calibration-clear');
    if (clearCal) clearCal.hidden = !intake.calibration;
    if (intake.natural) intakeRenderSourceBoxes();
  }

  function intakeRenderSource() {
    const empty = intakeEl('source-empty');
    const scroller = intakeEl('source-scroller');
    const img = intakeEl('source-image');
    if (!empty || !scroller || !img) return;
    if (!intake.sourceUrl) {
      empty.hidden = false;
      scroller.hidden = true;
      intake.natural = null;
      setText('source-size', '—');
      const overlay = intakeEl('source-overlay');
      if (overlay) overlay.innerHTML = '';
      img.removeAttribute('src');
      return;
    }
    empty.hidden = true;
    scroller.hidden = false;
    if (img.getAttribute('src') !== intake.sourceUrl) {
      img.onload = () => {
        intake.natural = { width: img.naturalWidth || 1, height: img.naturalHeight || 1 };
        setText('source-size', `${intake.natural.width} × ${intake.natural.height}`);
        intakeFitSource();
      };
      img.onerror = () => {
        intake.natural = null;
        intakeNotice('原图加载失败；如果是入库后的 inbox 图，请确认 _done/ 里还在', true);
      };
      img.src = intake.sourceUrl;
    } else if (intake.natural) {
      intakeRenderSourceBoxes();
    }
  }

  function intakeFitSource() {
    const viewer = intakeEl('source-viewer');
    if (!viewer || !intake.natural) return;
    const availableWidth = Math.max(80, viewer.clientWidth - 24);
    const availableHeight = Math.max(80, viewer.clientHeight - 24);
    const fit = Math.min(availableWidth / intake.natural.width, availableHeight / intake.natural.height);
    intake.fitScale = Math.max(0.02, fit);
    intake.zoom = 1;
    intakeApplySourceScale();
  }

  function intakeApplySourceScale() {
    const stage = intakeEl('source-stage');
    if (!stage || !intake.natural) return;
    const scale = intake.fitScale * intake.zoom;
    stage.style.width = `${Math.round(intake.natural.width * scale)}px`;
    stage.style.height = `${Math.round(intake.natural.height * scale)}px`;
    setText('source-zoom-label', `${Math.round(intake.zoom * 100)}%`);
    intakeRenderSourceBoxes();
    const pan = intake.mode === 'pan';
    stage.classList.toggle('is-pan', pan);
    setText('source-mode-hint', pan ? '平移：拖动画面；滚轮缩放' : '框选：拖出矩形；拖动框内部移动，拖角缩放');
  }

  function intakeRenderSourceBoxes() {
    const overlay = intakeEl('source-overlay');
    if (!overlay || !intake.natural) return;
    const scale = intake.fitScale * intake.zoom;
    const items = [];
    if (intake.calibration?.box) {
      const box = intake.calibration.box;
      items.push(`<div class="crop-box" style="left:${box.x * scale}px;top:${box.y * scale}px;width:${box.width * scale}px;height:${box.height * scale}px"><span class="crop-box-no">正文宽</span></div>`);
    }
    intake.figures.forEach((item, index) => {
      if (!item.box) return;
      const box = item.box;
      items.push(`<div class="crop-box${intake.activeSlot === index + 1 ? ' is-active' : ''}" data-source-box="${index}" style="left:${box.x * scale}px;top:${box.y * scale}px;width:${box.width * scale}px;height:${box.height * scale}px"><span class="crop-box-no">${index + 1}</span><span class="crop-box-handle" data-source-handle="${index}"></span></div>`);
    });
    overlay.innerHTML = items.join('');
  }

  function intakePoint(event) {
    const img = intakeEl('source-image');
    if (!img || !intake.natural) return { x: 0, y: 0 };
    const rect = img.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(intake.natural.width, (event.clientX - rect.left) / Math.max(1, rect.width) * intake.natural.width)),
      y: Math.max(0, Math.min(intake.natural.height, (event.clientY - rect.top) / Math.max(1, rect.height) * intake.natural.height))
    };
  }

  function intakeShowPending(box) {
    const pending = intakeEl('source-pending');
    if (!pending) return;
    if (box === null) { pending.hidden = true; return; }
    const scale = intake.fitScale * intake.zoom;
    pending.hidden = false;
    pending.style.left = `${box.x * scale}px`;
    pending.style.top = `${box.y * scale}px`;
    pending.style.width = `${box.width * scale}px`;
    pending.style.height = `${box.height * scale}px`;
    pending.innerHTML = `<span class="crop-box-no">${Math.round(box.width)}×${Math.round(box.height)}</span>`;
  }

  async function intakeCommitBox(box) {
    if (!window.PhysicsFigures) {
      intakeCropState('切图资源未加载，请重启 DSH 后重试', 'error');
      return;
    }
    const normalized = window.PhysicsFigures.normalizeBox(box, intake.natural);
    if (normalized === null) return;
    if (intake.calibrating) {
      intake.calibrating = false;
      intake.calibration = { textWidthPx: normalized.width, box: normalized, source: 'manual' };
      intakeRenderFigures();
      await intakeSave({ calibration: intake.calibration });
      intakeCropState('已标定正文宽 ' + Math.round(normalized.width) + ' px', 'saved');
      return;
    }
    const placement = window.PhysicsFigures.placementForType(intake.meta.type);
    intake.figures.push({ box: normalized, placement, widthCm: intakeWidthCm(normalized) });
    intakeRenderFigures();
    intakeScheduleCrop();
  }

  function intakeCropState(message, phase = 'idle') {
    intake.cropState = { phase, message };
    const node = intakeEl('crop-state');
    if (node) {
      node.textContent = message;
      node.className = `crop-state${phase === 'error' ? ' is-error' : phase === 'saved' ? ' is-ok' : ''}`;
    }
  }

  function intakeScheduleCrop() {
    window.clearTimeout(intake.cropTimer);
    intake.cropTimer = window.setTimeout(() => { void intakeSaveFigures(true); }, INTAKE_CROP_MS);
  }

  async function intakeReadFileData(file) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
  }

  async function intakeFetchFigureData(url) {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`读取旧题图失败（${response.status}）`);
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ''));
      reader.onerror = () => reject(reader.error ?? new Error('读取旧题图失败'));
      reader.readAsDataURL(blob);
    });
  }

  async function intakeSaveFigures(recrop) {
    if (intake.figures.length === 0 && !intake.draft) return;
    const target = intake.draft ?? await intakeEnsureDraft();
    if (!target) {
      intakeCropState('草稿还没准备好，稍后再试', 'error');
      return;
    }
    const seq = ++intake.cropSeq;
    intakeCropState(intake.figures.length === 0 ? '正在清空题图…' : '正在切图并保存…', 'saving');
    try {
      const payload = [];
      let trimmed = 0;
      for (const item of intake.figures) {
        let data = item._data ?? '';
        let box = item.box;
        let widthCm = item.widthCm;
        if (recrop && intake.sourceUrl && box && window.PhysicsCrop) {
          const cropped = await window.PhysicsCrop.cropToDataUrl(intake.sourceUrl, box);
          if (intake.autoTrim || intake.trimOnce.has(intake.figures.indexOf(item) + 1)) {
            let result = { trimmed: false, dataUrl: cropped, box: null };
            try {
              result = await window.PhysicsCrop.trimToDataUrl(cropped, { threshold: intake.trimThreshold, padding: 1 });
            } catch (error) {
              intakeNotice(`自动修剪失败（已保留原图）：${error?.message ?? error}`, true);
            }
            if (result.trimmed && result.box) {
              const ratio = box.width > 0 ? result.box.width / box.width : 1;
              box = { x: Math.round(box.x + result.box.x), y: Math.round(box.y + result.box.y), width: Math.round(result.box.width), height: Math.round(result.box.height) };
              widthCm = Math.min(15.6, Math.max(0.5, Math.round((Number(widthCm) || 6) * ratio * 100) / 100));
              data = result.dataUrl;
              trimmed += 1;
              item.box = box;
              item.widthCm = widthCm;
            } else {
              data = cropped;
            }
          } else {
            data = cropped;
          }
        }
        if (!data && target.figs) {
          const savedSlot = Number(item._savedSlot) || (payload.length + 1);
          const savedFig = target.figs[savedSlot - 1];
          if (savedFig) data = await intakeFetchFigureData(intakeFigureUrl(target, savedSlot));
        }
        if (!data) throw new Error(`第 ${payload.length + 1} 张题图没有可保存的像素`);
        item._data = data;
        payload.push({ data: data.replace(/^data:[^,]+,/, ''), box, placement: item.placement, widthCm });
      }
      const result = await apiJson(`${API_PREFIX}/draft/figs`, { method: 'POST', body: { id: target.id, figures: payload } });
      if (seq !== intake.cropSeq) return;
      if (result.ok !== true) {
        intakeCropState(result.message || '题图保存失败', 'error');
        return;
      }
      intake.draft = result.draft;
      intake.figures = (result.draft.figs ?? []).map((fig) => ({ box: fig.box, placement: fig.placement, widthCm: fig.widthCm }));
      intake.trimOnce.clear();
      intakeRenderFigures();
      intakeCropState(payload.length === 0 ? '已清空题图' : `已生成 ${payload.length} 张题图${trimmed ? `（修剪 ${trimmed} 张白边）` : ''}`, 'saved');
      if (window.PhysicsFigures) {
        intake.tex = window.PhysicsFigures.insertFigures(intake.tex, { figures: result.draft.figs ?? [] });
        intakeRenderTex();
        intakeScheduleSave();
        intakeSchedulePreview();
      }
    } catch (error) {
      if (seq === intake.cropSeq) intakeCropState(`裁切失败：${error?.message ?? error}`, 'error');
    }
  }

  async function intakeSave(patch = {}) {
    const target = intake.draft ?? await intakeEnsureDraft();
    if (!target) {
      intakeSetSave('error');
      return false;
    }
    intakeSetSave('saving');
    const body = { id: target.id, ...patch };
    const result = await apiJson(`${API_PREFIX}/draft/save`, { method: 'POST', body });
    if (result.ok !== true) {
      intakeSetSave('error');
      intakeNotice(result.message || '草稿保存失败', true);
      return false;
    }
    intake.draft = result.draft;
    intakeSetSave('saved');
    intakeRenderStatus();
    return true;
  }

  function intakeScheduleSave() {
    if (intake.draft === null && intake.tex.trim() === '' && intake.title.trim() === '') return;
    const signature = JSON.stringify([intake.draft?.id ?? '', intake.tex, intake.title, intake.meta]);
    if (signature === intake.savedSig) return;
    window.clearTimeout(intake.saveTimer);
    intake.saveTimer = window.setTimeout(async () => {
      intakeSetSave('saving');
      const ok = await intakeSave({ tex: intake.tex, title: intake.title, meta: intake.meta });
      if (ok) intake.savedSig = signature;
    }, INTAKE_SAVE_MS);
  }

  async function intakeEnsureDraft() {
    if (intake.draft) return intake.draft;
    if (intake.ensuring) return intake.ensuring;
    intake.ensuring = (async () => {
      const result = await apiJson(`${API_PREFIX}/draft`, { method: 'POST', body: { source: { kind: 'blank' }, tex: intake.tex } });
      if (result.ok !== true) {
        intakeNotice(result.message || '新建草稿失败', true);
        return null;
      }
      intake.draft = result.draft;
      await intakeRefreshDrafts({ open: false });
      intakeSetSave('saved');
      intakeRenderStatus();
      return result.draft;
    })().finally(() => { intake.ensuring = null; });
    return intake.ensuring;
  }

  function intakeApplyDraft(draft) {
    intake.draft = draft;
    intake.tex = typeof draft.tex === 'string' ? draft.tex : '';
    intake.title = typeof draft.title === 'string' ? draft.title : '';
    intake.meta = { ...intakeMetaDefault(), ...(draft.meta ?? {}) };
    intake.figures = (draft.figs ?? []).map((fig, index) => ({ box: fig.box, placement: fig.placement, widthCm: fig.widthCm, _savedSlot: index + 1 }));
    intake.calibration = draft.calibration ?? null;
    intake.sourceUrl = intakeSourceUrl(draft);
    intake.natural = null;
    intake.savedSig = JSON.stringify([draft.id, intake.tex, intake.title, intake.meta]);
    intake.commitState = 'idle';
    intake.committedId = null;
    intake.notice = null;
    intake.noticeError = false;
    intake.suggestedPoints = [];
    intake.similarHits = [];
    intake.preview = null;
    intake.previewState = 'idle';
    intake.cropState = { phase: 'idle', message: '拖框即切图' };
    intake.trimOnce.clear();
    intake.kpOpen = false;
    intakeRenderKpList();
    intakeRenderAll();
    intakeSetSave('saved');
    intakeScheduleSuggestions();
  }

  function intakeRenderAll() {
    intakeRenderDraftBar();
    intakeRenderMetaForm();
    intakeRenderTex();
    intakeRenderFigures();
    intakeRenderSource();
    intakeRenderPreview();
    intakeRenderStatus();
    intakeRenderSuggestions();
    const notice = intakeEl('intake-notice');
    if (notice) {
      notice.hidden = !intake.notice;
      notice.textContent = intake.notice ?? '';
      notice.classList.toggle('is-error', intake.noticeError);
    }
  }

  function intakeRenderTex() {
    const tex = intakeEl('intake-tex');
    if (tex && tex.value !== intake.tex) tex.value = intake.tex;
    intakeRenderStatus();
  }

  function intakeClearCard() {
    intake.draft = null;
    intake.tex = '';
    intake.title = '';
    intake.meta = intakeMetaDefault();
    intake.figures = [];
    intake.calibration = null;
    intake.sourceUrl = null;
    intake.natural = null;
    intake.savedSig = '';
    intake.preview = null;
    intake.previewState = 'idle';
    intake.commitState = 'idle';
    intake.committedId = null;
    intake.cropState = { phase: 'idle', message: '拖框即切图' };
    intake.trimOnce.clear();
    intake.kpOpen = false;
    window.clearTimeout(intake.suggestionTimer);
    intakeRenderKpList();
    intakeRenderAll();
    intakeSetSave('idle');
  }

  async function intakeRefreshDrafts({ open = true } = {}) {
    const result = await apiJson(`${API_PREFIX}/drafts`);
    const drafts = result.ok === true && Array.isArray(result.drafts) ? result.drafts : [];
    intake.drafts = drafts;
    intake.pending = drafts.filter((entry) => entry.committed === null || entry.committed === undefined);
    if (dashboardStats) {
      dashboardStats.drafts = drafts.length;
      dashboardStats.pendingDrafts = intake.pending.length;
      setText('quick-drafts-count', intake.pending.length);
      setText('quick-drafts-desc', intake.pending.length);
      const quickDraftText = $('#quick-drafts-text');
      if (quickDraftText) quickDraftText.textContent = intake.pending.length === 0
        ? '暂无待整理草稿；可在入库页新建，或从收集箱采集。'
        : `还有 ${intake.pending.length} 份草稿等待校对与入库。`;
      if (Number.isFinite(Number(dashboardStats.inbox))) {
        setStatValue('stat-inbox', Number(dashboardStats.inbox) + intake.pending.length, '题');
        setText('stat-drafts', drafts.length);
        setText('stat-inbox-detail', intake.pending.length === 0 ? '没有待入库内容' : `${intake.pending.length} 份待整理${Number(dashboardStats.inbox) > 0 ? ` · ${Number(dashboardStats.inbox)} 个 inbox 文件` : ''}`);
      }
      updateCounts();
    }
    intakeRenderDraftBar();
    if (open && intake.draft === null && intake.pending.length > 0) {
      await intakeOpenDraft(intake.pending[0].id);
    } else if (open && intake.draft === null && intake.pending.length === 0 && intake.tex.trim() === '') {
      intakeClearCard();
    }
    if (result.ok !== true) intakeNotice(result.message || '草稿列表读取失败', true);
  }

  async function intakeOpenDraft(id) {
    if (typeof id !== 'string' || id === '') return;
    const seq = ++intake.openSeq;
    const result = await apiJson(`${API_PREFIX}/draft?id=${encodeURIComponent(id)}`);
    if (seq !== intake.openSeq) return;
    if (result.ok !== true) {
      intakeNotice(result.message || `打不开 ${id}`, true);
      return;
    }
    intakeApplyDraft(result.draft);
    intakeNotice(null);
  }

  async function intakeNewDraft() {
    const result = await apiJson(`${API_PREFIX}/draft`, { method: 'POST', body: { source: { kind: 'blank' }, tex: '' } });
    if (result.ok !== true) {
      intakeNotice(result.message || '新建草稿失败', true);
      return;
    }
    intake.draft = result.draft;
    intakeApplyDraft(result.draft);
    await intakeRefreshDrafts({ open: false });
    intakeNotice('已新建一份空白草稿');
  }

  async function intakeAttachImage(file, kind = 'file') {
    if (!file) return;
    const target = intake.draft ?? await intakeEnsureDraft();
    if (!target) return;
    try {
      const dataUrl = await intakeReadFileData(file);
      const result = await apiJson(`${API_PREFIX}/draft/source`, {
        method: 'POST',
        body: { id: target.id, data: String(dataUrl).replace(/^data:[^,]+,/, ''), name: file.name || null, kind }
      });
      if (result.ok !== true) {
        intakeNotice(result.message || '原图保存失败', true);
        return;
      }
      intake.draft = result.draft;
      intake.sourceUrl = intakeSourceUrl(result.draft);
      intake.calibration = result.draft.calibration ?? intake.calibration;
      intake.natural = null;
      intakeRenderSource();
      intakeNotice('原图已保存；可以拖框切图或自动分析');
    } catch (error) {
      intakeNotice(`读取图片失败：${error?.message ?? error}`, true);
    }
  }

  async function intakeAutoLayout() {
    if (!intake.draft) {
      intakeNotice('先打开或新建一份草稿', true);
      return;
    }
    if (intake.draft.source?.kind !== 'inbox' || !intake.draft.source?.name) {
      intakeNotice('自动分析只适用于来自 inbox 的原图；请先选择/采集一张图片', true);
      return;
    }
    intakeCropState('正在分析版面…', 'saving');
    const result = await apiJson(`${API_PREFIX}/layout`, { method: 'POST', body: { inbox: intake.draft.source.name } });
    if (result.ok !== true) {
      intakeCropState(`自动分析失败：${result.message || ''}`, 'error');
      return;
    }
    const text = result.text ?? {};
    if (!Number.isFinite(Number(text.max_width)) || Number(text.max_width) <= 20) {
      intakeCropState('没能测出正文宽度，请手动标定', 'error');
      return;
    }
    const calibration = {
      textWidthPx: Number(text.max_width), box: null, source: 'auto',
      textLeft: text.left, textRight: text.right, textH: result.textH,
      deskewUrl: result.imageUrl ?? null,
      deskewDeg: result.rotation?.applied === true ? result.rotation.applied_deg : null
    };
    const saved = await apiJson(`${API_PREFIX}/draft/save`, { method: 'POST', body: { id: intake.draft.id, calibration } });
    if (saved.ok === true) {
      intake.draft = saved.draft;
      intake.calibration = saved.draft.calibration;
      const nextSourceUrl = intakeSourceUrl(saved.draft);
      if (nextSourceUrl !== intake.sourceUrl) intake.natural = null;
      intake.sourceUrl = nextSourceUrl;
    }
    const figures = Array.isArray(result.figures) ? result.figures : [];
    intake.figures = figures.map((figure) => {
      const box = { x: Math.round(figure.x0), y: Math.round(figure.y0), width: Math.round(figure.w), height: Math.round(figure.h) };
      return { box, placement: window.PhysicsFigures?.placementForType(intake.meta.type) ?? 'stemCenter', widthCm: intakeWidthCm(box) };
    });
    intakeRenderSource();
    intakeRenderFigures();
    intakeCropState(`自动分析完成：正文宽 ${Math.round(calibration.textWidthPx)} px，识别到 ${figures.length} 处题图`, 'saved');
    intakeScheduleCrop();
  }

  function intakeRenderPreview() {
    const placeholder = intakeEl('intake-preview-placeholder');
    const scroll = intakeEl('intake-preview-scroll');
    const image = intakeEl('intake-preview-image');
    const errors = intakeEl('intake-preview-errors');
    const meta = intakeEl('intake-preview-meta');
    if (!placeholder || !scroll || !image || !errors) return;
    const result = intake.preview;
    placeholder.hidden = false;
    scroll.hidden = true;
    errors.hidden = true;
    placeholder.innerHTML = '<svg class="icon"><use href="#i-eye"></use></svg><strong>点「预览」用真 xelatex 渲染</strong><p>编译失败的报错行可以直接跳到片段对应位置。</p>';
    if (meta) meta.textContent = '';
    if (intake.previewState === 'running') {
      placeholder.innerHTML = '<svg class="icon"><use href="#i-refresh"></use></svg><strong>编译中…</strong><p>正在跑 xelatex 两遍并转成 PNG。</p>';
      return;
    }
    if (result === null) return;
    if (result.ok === true) {
      placeholder.hidden = true;
      scroll.hidden = false;
      image.style.width = `${Math.round(intake.previewScale * 100)}%`;
      if (image.getAttribute('src') !== result.pngUrl) image.src = result.pngUrl;
      if (meta) meta.innerHTML = [
        result.cached ? '缓存命中' : `编译 ${result.compileMs} ms`,
        result.cached ? '' : `${result.passes ?? 1} 遍`,
        `转图 ${result.rasterMs} ms`,
        `共 ${result.ms} ms`,
        `${result.dpi} dpi`,
        `#${String(result.hash).slice(0, 8)}`
      ].filter(Boolean).map((part) => `<span>${escapeHtml(part)}</span>`).join('');
      return;
    }
    placeholder.hidden = true;
    errors.hidden = false;
    const list = Array.isArray(result.errors) ? result.errors : [];
    errors.innerHTML = [
      `<div class="intake-notice is-error">${escapeHtml(result.message || '编译未通过')}${result.code ? `（${escapeHtml(result.code)}）` : ''}</div>`,
      ...list.map((error, index) => `<div class="preview-error-row"><button class="preview-error-line" type="button" data-preview-line="${error.line ?? ''}">${error.line === null || error.line === undefined ? '—' : `第 ${error.line} 行`}</button><span>${escapeHtml(error.message ?? '')}</span></div>`),
      result.logTail ? `<details><summary class="meta-note">查看编译日志尾部</summary><pre class="preview-log">${escapeHtml(result.logTail)}</pre></details>` : ''
    ].join('');
  }

  async function intakeRunPreview(force = false) {
    if (intake.tex.trim() === '') {
      intakeNotice('片段为空，先写题或粘贴图片后写片段', true);
      return;
    }
    const seq = ++intake.previewSeq;
    intake.previewState = 'running';
    intakeRenderPreview();
    const result = await apiJson(`${API_PREFIX}/preview`, {
      method: 'POST',
      body: { tex: intake.tex, title: intake.title, draftId: intake.draft?.id ?? null, force: force === true }
    });
    if (seq !== intake.previewSeq) return;
    intake.preview = result;
    intake.previewState = 'done';
    intakeRenderPreview();
  }

  function intakeSchedulePreview() {
    if (!intake.autoPreview || intake.commitState === 'saving') return;
    window.clearTimeout(intake.autoPreviewTimer);
    intake.autoPreviewTimer = window.setTimeout(() => { void intakeRunPreview(false); }, INTAKE_PREVIEW_MS);
  }

  function intakeJumpToLine(line) {
    const tex = intakeEl('intake-tex');
    if (!tex || !Number.isFinite(Number(line)) || Number(line) < 1) return;
    const lines = intake.tex.split('\n');
    let start = 0;
    for (let index = 0; index < Number(line) - 1 && index < lines.length; index += 1) start += lines[index].length + 1;
    tex.focus();
    try { tex.setSelectionRange(start, start + (lines[Number(line) - 1]?.length ?? 0)); } catch { /* ignore */ }
  }

  function intakeRenderSuggestions() {
    const node = intakeEl('intake-suggestions');
    if (!node) return;
    const points = Array.isArray(intake.suggestedPoints) ? intake.suggestedPoints : [];
    const hits = Array.isArray(intake.similarHits) ? intake.similarHits : [];
    const lines = [];
    if (intake.tex.trim() === '') {
      node.innerHTML = '';
      return;
    }
    if (hits.length > 0) {
      lines.push(`<div class="suggestion-line"><span>疑似已入库：</span>${hits.map((hit) => `<span class="dup-badge" title="相似度 ${(hit.score * 100).toFixed(0)}%">${escapeHtml(hit.id)} · ${(hit.score * 100).toFixed(0)}%</span>`).join('')}</div>`);
    }
    if (points.length > 0) {
      lines.push(`<div class="suggestion-line"><span>知识点建议：</span>${points.map((point, index) => `<button class="suggest-chip" type="button" data-suggest-kp="${index}" title="${escapeHtml((point.path ?? []).join(' / '))}">＋ ${escapeHtml(point.name ?? point.id ?? '')}</button>`).join('')}</div>`);
    }
    node.innerHTML = lines.join('');
  }

  function intakeScheduleSuggestions() {
    window.clearTimeout(intake.suggestionTimer);
    if (intake.tex.trim() === '') {
      intake.suggestedPoints = [];
      intake.similarHits = [];
      intakeRenderSuggestions();
      return;
    }
    intake.suggestionTimer = window.setTimeout(() => { void intakeRunSuggestions(); }, 1200);
  }

  async function intakeRunSuggestions() {
    if (intake.tex.trim() === '') return;
    const token = intake.tex;
    const similarPromise = apiJson(`${API_PREFIX}/similar`, {
      method: 'POST',
      body: { items: [{ key: 'intake', tex: token }], threshold: 0.8, limit: 3 }
    });
    await intakeEnsureKnowledge();
    const pointsPromise = Promise.resolve(intake.kpData);
    const [similar, kp] = await Promise.all([similarPromise, pointsPromise]);
    if (intake.tex !== token) return;
    intake.similarHits = similar.ok === true ? (similar.matches?.intake ?? []) : [];
    if (kp?.ok === true) {
      const selected = new Set((intake.meta.knowledge ?? []).map((point) => `${point.library}:${point.id}`));
      const pool = kp.points ?? [];
      const suggested = window.PhysicsKnowledgeSuggest
        ? window.PhysicsKnowledgeSuggest.suggestKnowledge(intake.tex, intake.meta.source, pool, 4)
        : (() => {
          // 兜底：前端只做“长名字字面命中 + 来源主题”两层，够把候选摆出来；
          // 完整的 v1 关键词表在 knowledge-suggest.js 里，重启后自动优先使用。
          const source = String(intake.meta.source ?? '');
          const hits = [];
          for (const point of pool) {
            const name = String(point.name ?? '');
            if (name.length < 4) continue;
            if (intake.tex.includes(name) || (source !== '' && (name.includes(source) || source.includes(name)))) hits.push(point);
            if (hits.length >= 4) break;
          }
          return hits;
        })();
      intake.suggestedPoints = suggested.filter((point) => !selected.has(`${point.library}:${point.id}`));
    } else {
      intake.suggestedPoints = [];
    }
    intakeRenderSuggestions();
  }

  function intakeAddKnowledge(point) {
    const list = Array.isArray(intake.meta.knowledge) ? intake.meta.knowledge : [];
    const key = `${point.library ?? ''}:${point.id ?? point.name}`;
    if (list.some((entry) => `${entry.library ?? ''}:${entry.id ?? entry.name}` === key)) return;
    intake.meta = { ...intake.meta, knowledge: [...list, { library: point.library, id: point.id, name: point.name, path: point.path ?? [] }] };
    intake.kpQuery = '';
    intake.kpOpen = false;
    const input = intakeEl('intake-kp-input');
    if (input) input.value = '';
    intakeRenderKnowledgeChips();
    intakeScheduleSave();
  }

  function intakeRemoveKnowledge(index) {
    const list = Array.isArray(intake.meta.knowledge) ? intake.meta.knowledge.slice() : [];
    list.splice(index, 1);
    intake.meta = { ...intake.meta, knowledge: list };
    intakeRenderKnowledgeChips();
    intakeScheduleSave();
  }

  async function intakeEnsureKnowledge() {
    if (intake.kpData) return;
    const result = await apiJson(`${API_PREFIX}/knowledge-points`);
    if (result.ok === true) {
      intake.kpData = result;
      if (intake.kpOpen) intakeRenderKpList();
      intakeScheduleSuggestions();
    } else {
      intakeNotice(result.message || '知识点库读取失败', true);
    }
  }

  function intakePositionKpList() {
    const list = intakeEl('intake-kp-list');
    const input = intakeEl('intake-kp-input');
    if (!list || !input || list.hidden) return;
    const rect = input.getBoundingClientRect();
    const cap = Math.max(96, Math.min(360, Math.round(window.innerHeight * 0.42)));
    const available = Math.max(96, rect.top - 12);
    const height = Math.min(cap, available);
    list.style.left = `${Math.round(rect.left)}px`;
    list.style.width = `${Math.round(rect.width)}px`;
    list.style.maxHeight = `${height}px`;
    const actual = Math.min(list.scrollHeight, height);
    list.style.top = `${Math.max(8, Math.round(rect.top - actual - 6))}px`;
  }

  function intakeRenderKpList() {
    const list = intakeEl('intake-kp-list');
    const input = intakeEl('intake-kp-input');
    if (!list || !input) return;
    const query = intake.kpQuery.trim().toLowerCase();
    if (!intake.kpOpen || query === '') { list.hidden = true; return; }

    const points = Array.isArray(intake.kpData?.points) ? intake.kpData.points : [];
    const hits = points.filter((point) => {
      const haystack = [point.name, point.id, ...(point.path ?? [])].join(' ').toLowerCase();
      return haystack.includes(query);
    }).slice(0, 20);

    list.hidden = false;
    if (hits.length === 0) {
      list.innerHTML = '<div class="kp-option"><small>没搜到；换个关键词，或使用自己的知识点库</small></div>';
    } else {
      list.innerHTML = hits.map((point, index) => {
        const group = String(point.root ?? point.board ?? '').replace(/复习$/, '');
        const where = [group, ...(point.path ?? [])].filter((part) => part !== '' && part !== undefined).join(' · ');
        return `
        <button class="kp-option${index === intake.kpIndex ? ' is-active' : ''}" type="button" data-kp-index="${index}">
          <strong>${escapeHtml(point.name ?? point.id ?? '')}</strong>
          <small>${escapeHtml(where)}</small>
        </button>`;
      }).join('');
      list._hits = hits;
    }

    // 先按真实内容量高度，再贴到输入框上沿。随后两帧再量一次：
    // 输入框获得焦点的同时，外层 .meta-scroll 可能刚好为“滚到可见”而滚动，
    // 第一帧量到的位置会过期——这正是候选窗看起来不在上方的根因。
    intakePositionKpList();
    requestAnimationFrame(() => { if (intake.kpOpen) intakePositionKpList(); });
    window.setTimeout(() => { if (intake.kpOpen) intakePositionKpList(); }, 80);
    window.setTimeout(() => { if (intake.kpOpen) intakePositionKpList(); }, 180);
  }

  async function intakeCommit() {
    if (!intake.draft || intake.tex.trim() === '') return;
    intake.commitState = 'saving';
    intakeNotice(null);
    intakeRenderStatus();
    const started = Date.now();
    const saved = await intakeSave({ tex: intake.tex, title: intake.title, meta: intake.meta });
    if (!saved) {
      intake.commitState = 'idle';
      intakeRenderStatus();
      return;
    }
    const result = await apiJson(`${API_PREFIX}/commit`, { method: 'POST', body: { id: intake.draft.id } });
    const elapsed = Date.now() - started;
    if (elapsed < 200) await new Promise((resolve) => setTimeout(resolve, 200 - elapsed));
    if (result.ok !== true) {
      intake.commitState = 'idle';
      intakeNotice(result.message || '入库失败', true);
      intakeRenderStatus();
      return;
    }
    intake.commitState = 'saved';
    intake.committedId = result.id;
    intake.draft = result.draft ?? intake.draft;
    const committedMessage = result.duplicate
      ? `这道题之前已经入库过：${result.id}（没有重复写）`
      : `已入库 ${result.id}`;
    await intakeRefreshDrafts({ open: false });
    const next = intake.pending.find((entry) => entry.id !== intake.draft?.id);
    if (next) {
      await intakeOpenDraft(next.id);
      intakeNotice(`${committedMessage}；已切到下一份待整理`);
    } else {
      intakeClearCard();
      intakeNotice(`${committedMessage}；没有其它待整理草稿了，已清空`);
    }
    intakeRenderStatus();
    configCache = null;
    refreshDashboard({ silent: true });
  }

  async function intakeNextPending() {
    const next = intake.pending.find((entry) => entry.id !== intake.draft?.id) ?? intake.pending[0];
    if (!next) { intakeNotice('没有待整理草稿'); return; }
    await intakeOpenDraft(next.id);
  }

  async function intakeInit() {
    if (intake.initialized) return;
    intake.initialized = true;
    if (!window.PhysicsFigures || !window.PhysicsCrop) {
      intakeNotice('切图资源未加载：请重启 DSH 后使用自动切图/手动框选', true);
    }
    const kpList = intakeEl('intake-kp-list');
    if (kpList && kpList.parentElement !== document.body) document.body.append(kpList);
    try { intake.autoTrim = window.localStorage.getItem('physics-bank-v2.autoTrim') !== '0'; } catch { /* ignore */ }
    const autoTrim = intakeEl('figure-autotrim');
    if (autoTrim) autoTrim.checked = intake.autoTrim;
    await intakeRefreshDrafts({ open: true });
    intakeRenderAll();
  }

  function bindIntakeEvents() {
    $('#intake-draft-select')?.addEventListener('change', (event) => { void intakeOpenDraft(event.target.value); });
    $('#intake-refresh')?.addEventListener('click', () => { void intakeRefreshDrafts({ open: true }); });
    $('#intake-next')?.addEventListener('click', () => { void intakeNextPending(); });
    $('#intake-new')?.addEventListener('click', () => { void intakeNewDraft(); });
    $('#intake-pick')?.addEventListener('click', () => intakeEl('intake-file')?.click());
    $('#intake-file')?.addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      if (file) void intakeAttachImage(file, 'file');
      event.target.value = '';
    });

    $('#intake-mode')?.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-mode]');
      if (!button) return;
      intake.mode = button.dataset.mode === 'pan' ? 'pan' : 'draw';
      $$('#intake-mode button').forEach((item) => item.classList.toggle('is-active', item === button));
      intakeApplySourceScale();
    });

    $('#intake-calibrate')?.addEventListener('click', () => {
      intake.calibrating = !intake.calibrating;
      $('#intake-calibrate')?.classList.toggle('is-active', intake.calibrating);
      intakeNotice(intake.calibrating ? '标定模式：在正文上拖一个框' : null);
    });

    $('#intake-auto')?.addEventListener('click', () => { void intakeAutoLayout(); });

    const tex = $('#intake-tex');
    if (tex) {
      tex.addEventListener('input', () => {
        intake.tex = tex.value;
        intakeRenderStatus();
        intakeScheduleSave();
        intakeSchedulePreview();
        intakeScheduleSuggestions();
      });
      tex.addEventListener('keydown', (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          void intakeRunPreview(true);
          return;
        }
        if (event.key === 'Tab') {
          event.preventDefault();
          const start = tex.selectionStart;
          const end = tex.selectionEnd;
          intake.tex = `${intake.tex.slice(0, start)}    ${intake.tex.slice(end)}`;
          tex.value = intake.tex;
          tex.setSelectionRange(start + 4, start + 4);
          intakeRenderStatus();
          intakeScheduleSave();
        }
      });
    }
    $('#intake-tex-sample')?.addEventListener('click', () => {
      intake.tex = INTAKE_SAMPLE;
      intakeRenderTex();
      intakeScheduleSave();
      intakeScheduleSuggestions();
    });

    $('#intake-autopreview')?.addEventListener('change', (event) => {
      intake.autoPreview = event.target.checked;
      if (intake.autoPreview) intakeSchedulePreview();
    });
    $('#intake-preview-run')?.addEventListener('click', () => { void intakeRunPreview(true); });

    $('#intake-preview-errors')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-preview-line]');
      if (button) intakeJumpToLine(button.dataset.previewLine);
    });

    $$('[data-preview-zoom]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.previewZoom;
        if (action === 'fit') intake.previewScale = 1;
        else if (action === 'in') intake.previewScale = Math.min(4, intake.previewScale * 1.25);
        else intake.previewScale = Math.max(0.25, intake.previewScale / 1.25);
        intakeRenderPreview();
      });
    });

    $('#figure-autotrim')?.addEventListener('change', (event) => {
      intake.autoTrim = event.target.checked;
      try { window.localStorage.setItem('physics-bank-v2.autoTrim', event.target.checked ? '1' : '0'); } catch { /* ignore */ }
      intakeScheduleCrop();
    });
    $('#figure-threshold')?.addEventListener('change', (event) => {
      intake.trimThreshold = Math.max(5, Math.min(200, Number(event.target.value) || 30));
      event.target.value = String(intake.trimThreshold);
      intakeScheduleCrop();
    });
    $('#figure-backfill')?.addEventListener('click', () => {
      if (!window.PhysicsFigures) return;
      intake.tex = window.PhysicsFigures.insertFigures(intake.tex, { figures: intake.draft?.figs ?? intake.figures });
      intakeRenderTex();
      intakeScheduleSave();
    });
    $('#figure-clear')?.addEventListener('click', () => {
      intake.figures = [];
      intakeRenderFigures();
      intakeScheduleCrop();
    });
    $('#calibration-clear')?.addEventListener('click', async () => {
      intake.calibration = null;
      await intakeSave({ calibration: null });
      intakeRenderFigures();
      intakeRenderSourceBoxes();
    });

    $('#figure-list')?.addEventListener('change', (event) => {
      const width = event.target.closest('[data-figure-width]');
      if (width) {
        const index = Number(width.dataset.figureWidth);
        const value = Math.max(0.5, Math.min(15.6, Number(width.value) || 0.5));
        intake.figures[index].widthCm = value;
        intakeScheduleCrop();
        return;
      }
      const placement = event.target.closest('[data-figure-placement]');
      if (placement) {
        intake.figures[Number(placement.dataset.figurePlacement)].placement = placement.value;
        intakeScheduleCrop();
      }
    });
    $('#figure-list')?.addEventListener('click', (event) => {
      const action = event.target.closest('[data-figure-action]');
      if (action) {
        const index = Number(action.dataset.figureAction);
        const delta = Number(action.dataset.figureMove);
        const target = index + delta;
        if (target < 0 || target >= intake.figures.length) return;
        const [moved] = intake.figures.splice(index, 1);
        intake.figures.splice(target, 0, moved);
        intakeRenderFigures();
        intakeScheduleCrop();
        return;
      }
      const trim = event.target.closest('[data-figure-trim]');
      if (trim) {
        intake.trimOnce.add(Number(trim.dataset.figureTrim) + 1);
        intakeScheduleCrop();
        return;
      }
      const remove = event.target.closest('[data-figure-remove]');
      if (remove) {
        intake.figures.splice(Number(remove.dataset.figureRemove), 1);
        intakeRenderFigures();
        intakeScheduleCrop();
      }
    });
    $('#figure-list')?.addEventListener('mouseover', (event) => {
      const row = event.target.closest('[data-figure-index]');
      if (!row) return;
      intake.activeSlot = Number(row.dataset.figureIndex) + 1;
      intakeRenderSourceBoxes();
    });
    $('#figure-list')?.addEventListener('mouseout', () => {
      intake.activeSlot = null;
      intakeRenderSourceBoxes();
    });

    // —— 原图取景器 ——
    $$('[data-source-zoom]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!intake.natural) return;
        const action = button.dataset.sourceZoom;
        if (action === 'fit') {
          intakeFitSource();
          return;
        }
        if (action === 'one') {
          intake.fitScale = 1;
          intake.zoom = 1;
          intakeApplySourceScale();
          return;
        }
        intake.zoom = Math.max(0.25, Math.min(8, intake.zoom * (action === 'in' ? 1.25 : 0.8)));
        intakeApplySourceScale();
      });
    });

    const viewer = $('#source-viewer');
    const stage = $('#source-stage');
    if (viewer) {
      viewer.addEventListener('dragover', (event) => event.preventDefault());
      viewer.addEventListener('drop', (event) => {
        event.preventDefault();
        const file = event.dataTransfer?.files?.[0];
        if (file) void intakeAttachImage(file, 'drop');
      });
      viewer.addEventListener('wheel', (event) => {
        if (!intake.natural) return;
        event.preventDefault();
        intake.zoom = Math.max(0.25, Math.min(8, intake.zoom * (event.deltaY < 0 ? 1.12 : 0.89)));
        intakeApplySourceScale();
      }, { passive: false });
    }
    if (stage) {
      stage.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !intake.natural) return;
        if (event.target.closest('.crop-box')) return;
        const point = intakePoint(event);
        if (intake.mode === 'pan') {
          intake.sourceDrag = { kind: 'pan', x: event.clientX, y: event.clientY, left: intakeEl('source-scroller').scrollLeft, top: intakeEl('source-scroller').scrollTop };
          stage.setPointerCapture(event.pointerId);
          return;
        }
        intake.sourceDrag = { kind: 'draw', start: point, pointerId: event.pointerId };
        stage.setPointerCapture(event.pointerId);
      });
      stage.addEventListener('pointermove', (event) => {
        const drag = intake.sourceDrag;
        if (!drag) return;
        if (drag.kind === 'pan') {
          const scroller = intakeEl('source-scroller');
          scroller.scrollLeft = drag.left - (event.clientX - drag.x);
          scroller.scrollTop = drag.top - (event.clientY - drag.y);
          return;
        }
        if (drag.kind !== 'draw') return;
        const point = intakePoint(event);
        const box = window.PhysicsFigures.normalizeBox({
          x: drag.start.x, y: drag.start.y,
          width: point.x - drag.start.x, height: point.y - drag.start.y
        }, intake.natural);
        intakeShowPending(box ?? { x: drag.start.x, y: drag.start.y, width: 0, height: 0 });
      });
      stage.addEventListener('pointerup', (event) => {
        const drag = intake.sourceDrag;
        if (!drag) return;
        if (drag.kind === 'pan') { intake.sourceDrag = null; return; }
        if (drag.kind !== 'draw') return;
        intake.sourceDrag = null;
        intakeShowPending(null);
        const point = intakePoint(event);
        const box = window.PhysicsFigures.normalizeBox({
          x: drag.start.x, y: drag.start.y,
          width: point.x - drag.start.x, height: point.y - drag.start.y
        }, intake.natural);
        if (box) void intakeCommitBox(box);
      });
      stage.addEventListener('pointercancel', () => { intake.sourceDrag = null; intakeShowPending(null); });
      stage.addEventListener('click', (event) => {
        const handle = event.target.closest('[data-source-handle]');
        const box = event.target.closest('[data-source-box]');
        if (handle) { /* pointerdown handles resize */ }
        if (box) { /* selected */ }
      });
      stage.addEventListener('pointerdown', (event) => {
        const boxNode = event.target.closest('[data-source-box]');
        if (!boxNode) return;
        event.stopPropagation();
        const index = Number(boxNode.dataset.sourceBox);
        const handle = event.target.closest('[data-source-handle]') !== null;
        const point = intakePoint(event);
        intake.sourceDrag = { kind: handle ? 'resize' : 'move', index, start: point, box: { ...intake.figures[index].box }, pointerId: event.pointerId };
        stage.setPointerCapture(event.pointerId);
      }, true);
    }
    // 用 document 级 pointermove 处理框内拖动/缩放，避免被 overlay 重绘打断
    document.addEventListener('pointermove', (event) => {
      const drag = intake.sourceDrag;
      if (!drag || (drag.kind !== 'move' && drag.kind !== 'resize')) return;
      const point = intakePoint(event);
      const current = intake.figures[drag.index];
      if (!current) return;
      if (drag.kind === 'move') {
        const dx = Math.round(point.x - drag.start.x);
        const dy = Math.round(point.y - drag.start.y);
        current.box = window.PhysicsFigures.moveBox(drag.box, dx, dy, intake.natural);
      } else {
        current.box = window.PhysicsFigures.resizeBox(drag.box, 'se', point, intake.natural) ?? current.box;
      }
      intakeRenderSourceBoxes();
    });
    document.addEventListener('pointerup', () => {
      const drag = intake.sourceDrag;
      if (!drag || (drag.kind !== 'move' && drag.kind !== 'resize')) return;
      intake.sourceDrag = null;
      const current = intake.figures[drag.index];
      if (current) current.widthCm = intakeWidthCm(current.box);
      intakeRenderFigures();
      intakeScheduleCrop();
    });

    // —— 元数据 ——
    const metaInputs = ['intake-board', 'intake-type', 'intake-tags', 'intake-source', 'intake-track', 'intake-stage', 'intake-difficulty', 'intake-kind', 'intake-review', 'intake-review-note', 'intake-answer', 'intake-analysis'];
    for (const id of metaInputs) {
      const node = intakeEl(id);
      if (!node) continue;
      const handler = () => {
        intake.meta = intakeReadMeta();
        if (id === 'intake-track') {
          intake.meta.track = node.value;
          intake.meta.stage = '';
          intakeRenderMetaStage();
          intakeRenderOrigin();
        }
        intakeScheduleSave();
      };
      node.addEventListener('change', handler);
      node.addEventListener('input', handler);
    }
    intakeEl('intake-title')?.addEventListener('input', (event) => { intake.title = event.target.value; intakeScheduleSave(); });
    intakeEl('intake-origin')?.addEventListener('input', () => { intake.meta = intakeReadMeta(); intakeScheduleSave(); });
    intakeEl('intake-origin')?.addEventListener('change', () => { intake.meta = intakeReadMeta(); intakeScheduleSave(); });
    intakeEl('intake-suggestions')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-suggest-kp]');
      if (!button) return;
      const point = intake.suggestedPoints[Number(button.dataset.suggestKp)];
      if (point) {
        intakeAddKnowledge(point);
        intake.suggestedPoints = intake.suggestedPoints.filter((entry) => entry !== point);
        intakeRenderSuggestions();
      }
    });
    intakeEl('intake-kp-chips')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-kp-remove]');
      if (button) intakeRemoveKnowledge(Number(button.dataset.kpRemove));
    });
    intakeEl('intake-kp-input')?.addEventListener('focus', () => {
      void intakeEnsureKnowledge();
      intake.kpOpen = true;
      intake.kpQuery = intakeEl('intake-kp-input').value;
      intakeRenderKpList();
      requestAnimationFrame(() => { if (intake.kpOpen) intakePositionKpList(); });
    });
    intakeEl('intake-kp-input')?.addEventListener('input', (event) => {
      intake.kpQuery = event.target.value;
      intake.kpIndex = 0;
      intake.kpOpen = true;
      intakeRenderKpList();
    });
    intakeEl('intake-kp-input')?.addEventListener('keydown', (event) => {
      const hits = intakeEl('intake-kp-list')?._hits ?? [];
      if (event.key === 'ArrowDown') { event.preventDefault(); intake.kpIndex = Math.min(intake.kpIndex + 1, Math.max(0, hits.length - 1)); intakeRenderKpList(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); intake.kpIndex = Math.max(0, intake.kpIndex - 1); intakeRenderKpList(); }
      else if (event.key === 'Enter') { event.preventDefault(); const hit = hits[intake.kpIndex] ?? hits[0]; if (hit) intakeAddKnowledge(hit); }
      else if (event.key === 'Escape') { intake.kpOpen = false; intakeRenderKpList(); }
    });
    intakeEl('intake-kp-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-kp-index]');
      const hits = intakeEl('intake-kp-list')?._hits ?? [];
      if (!button) return;
      const hit = hits[Number(button.dataset.kpIndex)];
      if (hit) intakeAddKnowledge(hit);
    });
    document.addEventListener('click', (event) => {
      if (event.target.closest('#intake-kp-list') || event.target === intakeEl('intake-kp-input')) return;
      if (intake.kpOpen) {
        intake.kpOpen = false;
        intakeRenderKpList();
      }
    });
    intakeEl('intake-meta-scroll')?.addEventListener('scroll', () => {
      if (intake.kpOpen) intakePositionKpList();
    }, { passive: true });
    window.addEventListener('resize', () => { if (intake.kpOpen) intakePositionKpList(); });
    window.addEventListener('scroll', () => { if (intake.kpOpen) intakePositionKpList(); }, { passive: true });
    // 工作台主区是 #viewport 内部滚动，不是 window；焦点把输入框滚进视口时，
    // 候选窗如果不跟着重算，就会停在“滚动前”的位置——看起来掉到输入框下面。
    $('#viewport')?.addEventListener('scroll', () => { if (intake.kpOpen) intakePositionKpList(); }, { passive: true });

    $('#intake-commit')?.addEventListener('click', () => { void intakeCommit(); });
    $('#intake-next-question')?.addEventListener('click', () => { void intakeNewDraft(); });
    window.addEventListener('resize', () => {
      if (state.space === 'intake' && intake.natural) intakeFitSource();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !metaEdit.id) return;
      if (document.activeElement?.id === 'meta-kp-input') return;
      closeMetaEditor();
    });

    document.addEventListener('paste', (event) => {
      if (state.space !== 'intake') return;
      if (event.target === intakeEl('intake-tex') || event.target.closest?.('input, textarea')) return;
      const file = Array.from(event.clipboardData?.files ?? []).find((item) => item.type.startsWith('image/'));
      if (file) { event.preventDefault(); void intakeAttachImage(file, 'paste'); }
    });
  }

  function intakeRenderMetaStage() {
    const stage = intakeEl('intake-stage');
    if (!stage) return;
    const options = INTAKE_STAGES[intake.meta.track] ?? [];
    stage.innerHTML = ['<option value="">未标</option>', ...options.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join('');
    stage.value = intake.meta.stage ?? '';
  }

  /* ------------------------------------------------------------------ */
  /* 收集箱：inbox 监控 / OCR / 整理 / 拆题 / TeX 扫描                  */
  /* ------------------------------------------------------------------ */

  const collectState = {
    inbox: { items: [], sources: [], done: 0, pending: 0, pollMs: 0 },
    selected: null,
    text: '',
    split: null,
    selectedFragments: new Set(),
    matches: {},
    matchItems: {},
    generatedSignature: '',
    ocrModel: 'local',
    cleanModel: 'local',
    autoPolish: false,
    busy: false,
    pollTimer: 0,
    ocrPrompt: null,
    polishPrompt: null,
    initialized: false
  };

  const texState = {
    scan: null,
    uploads: [],
    file: null,
    segments: [],
    selected: new Set(),
    matches: {},
    busy: false,
    initialized: false
  };

  function collectNotice(message, error = false) {
    const node = $('#collect-notice');
    if (!node) return;
    node.hidden = !message;
    node.textContent = message ?? '';
    node.classList.toggle('is-error', error === true);
  }

  function texNotice(message, error = false) {
    const node = $('#tex-notice');
    if (!node) return;
    node.hidden = !message;
    node.textContent = message ?? '';
    node.classList.toggle('is-error', error === true);
  }

  function inboxAssetUrl(name, mtime = '') {
    return `${API_PREFIX}/asset?scope=inbox&path=${encodeURIComponent(name)}&v=${encodeURIComponent(mtime)}`;
  }

  function collectModelProviders(role) {
    return externalProviders.filter((provider) => provider.enabled !== false
      && (provider.role === role || provider.role === 'both'));
  }

  function populateCollectModels() {
    const ocr = $('#collect-ocr-model');
    const clean = $('#collect-clean-model');
    if (!ocr || !clean) return;
    const ocrValue = ocr.value || collectState.ocrModel;
    const cleanValue = clean.value || collectState.cleanModel;
    ocr.innerHTML = [
      '<option value="local">本地 · glm-ocr</option>',
      ...collectModelProviders('ocr').map((provider) => `<option value="ext:${escapeHtml(provider.id)}">${escapeHtml(provider.name)} · ${escapeHtml(provider.model)}</option>`)
    ].join('');
    clean.innerHTML = [
      '<option value="local">本地 · qwen3:1.7b</option>',
      ...collectModelProviders('clean').map((provider) => `<option value="ext:${escapeHtml(provider.id)}">${escapeHtml(provider.name)} · ${escapeHtml(provider.model)}</option>`)
    ].join('');
    if ([...ocr.options].some((option) => option.value === ocrValue)) ocr.value = ocrValue;
    if ([...clean.options].some((option) => option.value === cleanValue)) clean.value = cleanValue;
  }

  function renderCollectInbox() {
    const list = $('#collect-image-list');
    const sources = $('#collect-source-list');
    if (!list) return;
    const inbox = collectState.inbox;
    const main = inbox.items.filter((item) => item.source === 'inbox');
    setText('collect-inbox-count', main.length);
    setText('inbox-manual-count', inbox.pending ?? main.length);
    if (main.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">inbox 里还没有图片。上传、拖入或粘贴一张截图。</p>';
    } else {
      list.innerHTML = main.map((item) => `
        <button class="collect-image-item${collectState.selected === item.name ? ' is-active' : ''}" type="button" data-inbox-name="${escapeHtml(item.name)}">
          <img src="${escapeHtml(inboxAssetUrl(item.name, item.modifiedAt))}" alt="${escapeHtml(item.name)}" loading="lazy">
          <span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(new Date(item.modifiedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</small></span>
        </button>`).join('');
    }
    if (sources) {
      sources.innerHTML = (inbox.sources ?? []).length === 0
        ? '<p class="collect-empty-note">没有额外监控文件夹；在插件配置 inbox.sources 里添加 iCloud 等目录。</p>'
        : (inbox.sources ?? []).map((source) => `
          <div class="collect-source-row"><span>${escapeHtml(source.label)}</span><span>${source.pending} 待取</span>${source.pending > 0 ? `<button type="button" data-pull-source="${escapeHtml(source.id)}">取用</button>` : ''}</div>`).join('');
    }
    const monitor = $('#collect-monitor span');
    if (monitor) monitor.textContent = `监控中 · ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    const nav = $('#nav-inbox-count');
    if (nav) {
      nav.textContent = String(inbox.pending ?? 0);
      nav.hidden = (inbox.pending ?? 0) === 0;
    }
    if (collectState.selected === null && main.length > 0) selectInboxImage(main[0].name);
    if (collectState.selected !== null && !main.some((item) => item.name === collectState.selected) && collectState.text === '') {
      selectInboxImage(main[0]?.name ?? null);
    }
  }

  async function refreshCollectInbox(options = {}) {
    if (collectState.busy && options.force !== true) return;
    collectState.busy = true;
    const result = await apiJson(`${API_PREFIX}/inbox`);
    collectState.busy = false;
    if (result.ok !== true) {
      collectNotice(result.message || 'inbox 读取失败', true);
      return;
    }
    collectState.inbox = {
      items: Array.isArray(result.items) ? result.items : [],
      sources: Array.isArray(result.sources) ? result.sources : [],
      done: Number(result.done) || 0,
      pending: Number(result.pending) || 0,
      pollMs: Number(result.pollMs) || 0
    };
    renderCollectInbox();
  }

  function selectInboxImage(name) {
    const changed = collectState.selected !== name;
    collectState.selected = name;
    if (changed) {
      collectState.text = '';
      collectState.split = null;
      collectState.selectedFragments = new Set();
      collectState.generatedSignature = '';
      const area = $('#collect-text');
      if (area) area.value = '';
      renderCollectSplit();
    }
    const item = collectState.inbox.items.find((entry) => entry.name === name) ?? null;
    const image = $('#collect-image');
    const empty = $('#collect-image-empty');
    if (!image || !empty) return;
    if (name === null) {
      image.hidden = true;
      image.removeAttribute('src');
      empty.hidden = false;
      setText('collect-selected-name', '还没有选图');
      setText('collect-selected-meta', '选择左侧一张截图，或上传/粘贴');
      return;
    }
    image.hidden = false;
    empty.hidden = true;
    image.src = inboxAssetUrl(name, item?.modifiedAt ?? '');
    setText('collect-selected-name', name);
    setText('collect-selected-meta', item ? `${item.bytes ?? 0} bytes · ${new Date(item.modifiedAt).toLocaleString('zh-CN')}` : 'inbox 图片');
    renderCollectInbox();
  }

  async function uploadInboxFiles(files) {
    const list = Array.from(files ?? []).filter((file) => file.type.startsWith('image/'));
    if (list.length === 0) return;
    let last = null;
    for (const file of list) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
        reader.readAsDataURL(file);
      });
      const result = await apiJson(`${API_PREFIX}/inbox/import`, {
        method: 'POST',
        body: { data: dataUrl.replace(/^data:[^,]+,/, ''), name: file.name }
      });
      if (result.ok === true) last = result.name;
      else collectNotice(result.message || `上传 ${file.name} 失败`, true);
    }
    await refreshCollectInbox({ force: true });
    if (last) selectInboxImage(last);
    showToast(last ? `已加入 inbox：${last}` : '上传完成');
  }

  async function pullInboxSource(source) {
    const sourceEntry = collectState.inbox.sources.find((entry) => entry.id === source);
    if (!sourceEntry) return;
    collectNotice(`正在从 ${sourceEntry.label} 取用…`);
    const result = await apiJson(`${API_PREFIX}/inbox/pull`, { method: 'POST', body: { source } });
    if (result.ok !== true) {
      collectNotice(result.message || '取用失败', true);
      return;
    }
    await refreshCollectInbox({ force: true });
    if (result.name) selectInboxImage(result.name);
    collectNotice(`已取用 ${result.name} 到 inbox`);
  }

  async function getOcrPrompt() {
    if (typeof collectState.ocrPrompt === 'string') return collectState.ocrPrompt;
    const result = await apiJson(`${API_PREFIX}/ocr/status`);
    if (result.ok === true && typeof result.prompt === 'string') collectState.ocrPrompt = result.prompt;
    return collectState.ocrPrompt ?? '';
  }

  async function getPolishPrompt() {
    if (typeof collectState.polishPrompt === 'string') return collectState.polishPrompt;
    const result = await getConfigData();
    if (result.ok === true && typeof result.config?.ocr?.polishPrompt === 'string') collectState.polishPrompt = result.config.ocr.polishPrompt;
    return collectState.polishPrompt ?? '';
  }

  async function externalChat(providerId, messages) {
    return apiV2(`${API_V2}/external/chat`, { method: 'POST', body: { providerId, messages, temperature: 0 } });
  }

  async function imageAsDataUrl(name) {
    const response = await fetch(inboxAssetUrl(name), { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`读取图片失败（${response.status}）`);
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
      reader.readAsDataURL(blob);
    });
  }

  async function runCollectOcr(enhance = false) {
    if (!collectState.selected) {
      collectNotice('先在左边选一张图', true);
      return;
    }
    const modelValue = $('#collect-ocr-model')?.value ?? 'local';
    const providerId = modelValue.startsWith('ext:') ? modelValue.slice(4) : null;
    collectState.busy = true;
    setText('collect-recognize-state', '识别中…');
    collectNotice(`正在识别 ${collectState.selected}…`);
    try {
      let text = '';
      if (providerId === null) {
        const body = enhance && window.PhysicsCrop
          ? (async () => {
            const scaled = await window.PhysicsCrop.upscaleToDataUrl(inboxAssetUrl(collectState.selected), 2);
            collectNotice(`已放大到 ${scaled.width}×${scaled.height}，正在识别…`);
            return { images: [scaled.dataUrl], model: 'glm-ocr' };
          })()
          : Promise.resolve({ inbox: collectState.selected, model: 'glm-ocr' });
        const result = await apiJson(`${API_PREFIX}/ocr`, { method: 'POST', body: await body });
        if (result.ok !== true) throw new Error(result.message || '识别失败');
        text = result.response ?? result.text ?? '';
      } else {
        const prompt = await getOcrPrompt();
        let dataUrl = await imageAsDataUrl(collectState.selected);
        if (enhance && window.PhysicsCrop) {
          const scaled = await window.PhysicsCrop.upscaleToDataUrl(dataUrl, 2);
          dataUrl = scaled.dataUrl;
        }
        const result = await externalChat(providerId, [
          { role: 'system', content: prompt || '识别这张物理题图片，只输出题目文字，不要解释。' },
          { role: 'user', content: [
            { type: 'text', text: '识别这张图片中的物理题。' },
            { type: 'image_url', image_url: { url: dataUrl } }
          ] }
        ]);
        if (result.ok !== true) throw new Error(result.message || '外部模型识别失败');
        text = result.text ?? '';
      }
      collectState.text = text;
      const area = $('#collect-text');
      if (area) area.value = text;
      collectState.split = null;
      renderCollectSplit();
      setText('collect-recognize-state', '已识别');
      collectNotice(`识别完成 · ${text.length} 字${enhance ? '（增强）' : ''}`);
      if ($('#collect-auto-polish')?.checked) await runCollectPolish();
    } catch (error) {
      setText('collect-recognize-state', '识别失败');
      collectNotice(error?.message ?? String(error), true);
    } finally {
      collectState.busy = false;
    }
  }

  async function runCollectPolish() {
    const text = ($('#collect-text')?.value ?? collectState.text).trim();
    if (text === '') {
      collectNotice('先识别或粘贴文字', true);
      return;
    }
    const modelValue = $('#collect-clean-model')?.value ?? 'local';
    const providerId = modelValue.startsWith('ext:') ? modelValue.slice(4) : null;
    collectState.busy = true;
    collectNotice('正在整理格式与单位…');
    try {
      let output = '';
      if (providerId === null) {
        const result = await apiJson(`${API_PREFIX}/polish`, { method: 'POST', body: { text, model: 'qwen3:1.7b' } });
        if (result.ok !== true) throw new Error(result.message || '整理失败');
        output = result.text ?? '';
        collectNotice(result.verdict === 'ok' ? '整理完成：内容与原文一致，只动了排版' : `整理完成，但${result.reason ?? '内容与原文不完全一致'}，请核对`);
      } else {
        const system = await getPolishPrompt();
        const result = await externalChat(providerId, [
          { role: 'system', content: system || '整理物理题的格式、单位与公式排版；不要改写题目内容。' },
          { role: 'user', content: text }
        ]);
        if (result.ok !== true) throw new Error(result.message || '外部模型整理失败');
        output = result.text ?? '';
        collectNotice('外部模型整理完成；请核对内容是否被改写');
      }
      collectState.text = output;
      const area = $('#collect-text');
      if (area) area.value = output;
      renderCollectSplit();
    } catch (error) {
      collectNotice(error?.message ?? String(error), true);
    } finally {
      collectState.busy = false;
    }
  }

  async function runCollectSplit() {
    const text = ($('#collect-text')?.value ?? collectState.text).trim();
    if (text === '') {
      collectNotice('先识别或粘贴文字', true);
      return;
    }
    if (!window.PhysicsSplit) {
      collectNotice('拆题模块未加载，请重启 DSH', true);
      return;
    }
    const result = window.PhysicsSplit.convert(text);
    const fragments = (result.blocks ?? []).map((block, index) => ({
      index,
      num: block.num,
      tex: block.tex,
      kind: block.kind,
      options: block.options,
      subqs: block.subqs
    }));
    collectState.split = { fragments, notes: result.notes ?? [] };
    collectState.selectedFragments = new Set(fragments.map((fragment) => fragment.index));
    collectState.generatedSignature = '';
    collectState.matches = {};
    collectState.matchItems = {};
    renderCollectSplit();
    if (fragments.length === 0) {
      collectNotice('没有拆出题段；检查题号格式', true);
      return;
    }
    const similar = await apiJson(`${API_PREFIX}/similar`, {
      method: 'POST',
      body: { items: fragments.map((fragment) => ({ key: String(fragment.index), tex: fragment.tex })), threshold: 0.8 }
    });
    if (similar.ok === true) {
      collectState.matches = similar.matches ?? {};
      collectState.matchItems = similar.items ?? {};
      renderCollectSplit();
    }
    collectNotice(`已拆成 ${fragments.length} 段${(result.notes ?? []).length > 0 ? `；${result.notes.join('；')}` : ''}`);
  }

  function collectFragmentHtml(fragment) {
    return renderQuestionBody({ id: `split-${fragment.index}`, excerpt: '' }, fragment.tex);
  }

  function renderCollectSplit() {
    const list = $('#collect-split-list');
    if (!list) return;
    const split = collectState.split;
    setText('collect-split-count', split?.fragments?.length ?? 0);
    const generate = $('#collect-generate');
    if (generate) generate.disabled = !split || split.fragments.length === 0 || collectState.selectedFragments.size === 0;
    if (!split || split.fragments.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">识别后点「拆题」，这里会出现按题号拆开的片段。</p>';
      setText('collect-split-foot', '');
      return;
    }
    list.innerHTML = split.fragments.map((fragment) => {
      const selected = collectState.selectedFragments.has(fragment.index);
      const hits = collectState.matches[String(fragment.index)] ?? [];
      const dup = hits.length > 0
        ? `<span class="dup-badge" title="相似度 ${(hits[0].score * 100).toFixed(0)}%">疑似 ${escapeHtml(hits[0].id)} · ${(hits[0].score * 100).toFixed(0)}%</span>`
        : '';
      return `<article class="collect-split-card${selected ? ' is-selected' : ''}">
        <label class="collect-split-top"><input type="checkbox" data-fragment="${fragment.index}"${selected ? ' checked' : ''}><strong>第 ${fragment.index + 1} 题</strong><span class="tag tag--type">${escapeHtml(fragment.kind)}</span>${dup}</label>
        <div class="collect-split-body">${collectFragmentHtml(fragment)}</div>
      </article>`;
    }).join('');
    const foot = $('#collect-split-foot');
    if (foot) foot.textContent = `已选 ${collectState.selectedFragments.size} / ${split.fragments.length} 段${collectState.generatedSignature === '' ? '' : ' · 已生成草稿'}`;
  }

  async function generateCollectDrafts() {
    const split = collectState.split;
    if (!split || split.fragments.length === 0) return;
    const signature = `${collectState.selected}|${split.fragments.length}|${split.fragments[0]?.tex.slice(0, 40)}`;
    if (signature === collectState.generatedSignature) {
      collectNotice('这一批已经生成过草稿，避免重复', true);
      return;
    }
    const fragments = split.fragments.filter((fragment) => collectState.selectedFragments.has(fragment.index));
    if (fragments.length === 0) return;
    collectState.busy = true;
    const created = [];
    for (const fragment of fragments) {
      const made = await apiJson(`${API_PREFIX}/draft`, {
        method: 'POST',
        body: { tex: fragment.tex, source: collectState.selected === null ? { kind: 'ocr' } : { kind: 'inbox', name: collectState.selected } }
      });
      if (made.ok !== true) continue;
      await apiJson(`${API_PREFIX}/draft/save`, {
        method: 'POST',
        body: {
          id: made.draft.id,
          title: `第 ${fragment.index + 1} 题`,
          meta: fragment.kind === '选择题' ? { type: '选择题' } : {}
        }
      });
      created.push(made.draft.id);
    }
    collectState.busy = false;
    if (created.length > 0) {
      collectState.generatedSignature = signature;
      renderCollectSplit();
      collectNotice(`已生成 ${created.length} 份待整理草稿；到「入库」逐题校对`);
      configCache = null;
      refreshDashboard({ silent: true });
      intakeRefreshDrafts({ open: true });
    } else {
      collectNotice('生成草稿失败', true);
    }
  }

  function initCollect() {
    if (!collectState.initialized) {
      collectState.initialized = true;
      populateCollectModels();
      const poll = () => {
        if (state.space !== 'inbox' || state.inboxTab !== 'manual') return;
        refreshCollectInbox();
      };
      collectState.pollTimer = window.setInterval(poll, 15000);
    }
    populateCollectModels();
    refreshCollectInbox({ force: true });
  }

  function stopCollectPolling() {
    // interval is kept but poll() is a no-op outside inbox; explicit no-op for clarity
  }

  function bindCollectEvents() {
    $('#collect-refresh')?.addEventListener('click', () => { refreshCollectInbox({ force: true }); });
    $('#collect-upload')?.addEventListener('click', () => $('#collect-file')?.click());
    $('#collect-file')?.addEventListener('change', (event) => {
      uploadInboxFiles(event.target.files);
      event.target.value = '';
    });
    $('#collect-image-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-inbox-name]');
      if (button) selectInboxImage(button.dataset.inboxName);
    });
    $('#collect-source-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-pull-source]');
      if (button) pullInboxSource(button.dataset.pullSource);
    });
    $('#collect-run-ocr')?.addEventListener('click', () => runCollectOcr(false));
    $('#collect-run-enhance')?.addEventListener('click', () => runCollectOcr(true));
    $('#collect-run-polish')?.addEventListener('click', () => runCollectPolish());
    $('#collect-run-split')?.addEventListener('click', () => runCollectSplit());
    $('#collect-text')?.addEventListener('input', (event) => { collectState.text = event.target.value; });
    $('#collect-auto-polish')?.addEventListener('change', (event) => { collectState.autoPolish = event.target.checked; });
    $('#collect-ocr-model')?.addEventListener('change', (event) => { collectState.ocrModel = event.target.value; });
    $('#collect-clean-model')?.addEventListener('change', (event) => { collectState.cleanModel = event.target.value; });
    $('#collect-split-all')?.addEventListener('click', () => {
      if (!collectState.split) return;
      const all = collectState.split.fragments.every((fragment) => collectState.selectedFragments.has(fragment.index));
      collectState.selectedFragments = new Set(all ? [] : collectState.split.fragments.map((fragment) => fragment.index));
      renderCollectSplit();
    });
    $('#collect-split-list')?.addEventListener('change', (event) => {
      const input = event.target.closest('[data-fragment]');
      if (!input) return;
      const index = Number(input.dataset.fragment);
      if (input.checked) collectState.selectedFragments.add(index);
      else collectState.selectedFragments.delete(index);
      renderCollectSplit();
    });
    $('#collect-generate')?.addEventListener('click', generateCollectDrafts);

    const work = $('.collect-work');
    work?.addEventListener('dragover', (event) => { event.preventDefault(); work.classList.add('is-over'); });
    work?.addEventListener('dragleave', () => work.classList.remove('is-over'));
    work?.addEventListener('drop', (event) => {
      event.preventDefault();
      work.classList.remove('is-over');
      uploadInboxFiles(event.dataTransfer?.files);
    });
    document.addEventListener('paste', (event) => {
      if (state.space !== 'inbox' || state.inboxTab !== 'manual') return;
      if (event.target.closest?.('input, textarea')) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
      if (files.length > 0) {
        event.preventDefault();
        uploadInboxFiles(files);
      }
    });

    // —— TeX ——
    $('#tex-scan')?.addEventListener('click', scanTexSource);
    $('#tex-upload')?.addEventListener('click', () => $('#tex-files')?.click());
    $('#tex-files')?.addEventListener('change', async (event) => {
      const files = Array.from(event.target.files ?? []);
      texState.uploads = [];
      for (const file of files) {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ''));
          reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
          reader.readAsDataURL(file);
        });
        texState.uploads.push({ name: file.name, rel: file.webkitRelativePath || file.name, data });
      }
      event.target.value = '';
      if (texState.uploads.length > 0) scanTexSource();
    });
    $('#tex-track')?.addEventListener('change', () => {
      const stage = $('#tex-stage');
      if (!stage) return;
      const options = INTAKE_STAGES[$('#tex-track')?.value] ?? [];
      stage.innerHTML = ['<option value="">未标</option>', ...options.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join('');
    });
    $('#tex-file-list')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tex-file]');
      if (!button) return;
      const file = texState.scan?.files?.find((entry) => entry.file === button.dataset.texFile) ?? null;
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
    $('#tex-import')?.addEventListener('click', importTexSegments);
  }

  async function scanTexSource() {
    const dir = $('#tex-dir')?.value.trim() ?? '';
    if (dir === '' && texState.uploads.length === 0) {
      texNotice('填写目录/tex 文件，或先选择文件', true);
      return;
    }
    if (dir !== '') texState.uploads = [];
    texNotice('正在扫描…');
    const result = await apiJson(`${API_PREFIX}/tex-scan`, {
      method: 'POST',
      body: {
        dir,
        uploads: texState.uploads,
        recursive: true,
        excludeBackups: $('#tex-exclude-backups')?.checked !== false
      }
    });
    if (result.ok !== true) {
      texNotice(result.message || '扫描失败', true);
      return;
    }
    texState.scan = result;
    texState.file = null;
    texState.segments = [];
    texState.selected = new Set();
    renderTexFiles();
    const note = $('#tex-source-note');
    if (note) note.textContent = `${result.files?.length ?? 0} 个文件${(result.missing ?? []).length ? ` · 缺图 ${result.missing.length}` : ''}${result.truncated ? ' · 已截断' : ''}`;
    texNotice(`扫描到 ${result.files?.length ?? 0} 个文件`);
    if (result.files?.length > 0) loadTexFile(result.files[0]);
  }

  function renderTexFiles() {
    const list = $('#tex-file-list');
    if (!list) return;
    const files = texState.scan?.files ?? [];
    setText('inbox-tex-count', files.length);
    if (files.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">还没有文件。</p>';
      return;
    }
    list.innerHTML = files.map((file) => `
      <button class="tex-file-item${texState.file?.file === file.file ? ' is-active' : ''}" type="button" data-tex-file="${escapeHtml(file.file)}">
        <strong>${escapeHtml(file.rel ?? file.file)}</strong>
        <small>${file.segments?.length ?? 0} 段${file.error ? ` · ${escapeHtml(file.error)}` : ''}</small>
      </button>`).join('');
  }

  async function loadTexFile(file) {
    if (!file) return;
    texState.file = file;
    renderTexFiles();
    setText('tex-current-file', file.rel ?? file.file);
    const result = await apiJson(`${API_PREFIX}/tex/file-bodies`, {
      method: 'POST',
      body: { dir: texState.scan?.dir ?? '', file: file.path ?? file.file }
    });
    if (result.ok !== true) {
      texNotice(result.message || '读取文件正文失败', true);
      return;
    }
    const bodies = new Map((result.segments ?? []).map((segment) => [segment.index, segment.body]));
    texState.segments = (file.segments ?? []).map((segment) => ({ ...segment, body: bodies.get(segment.index) ?? segment.teaser ?? '' }));
    texState.selected = new Set(texState.segments.map((segment) => segment.index));
    texState.matches = {};
    renderTexSegments();
    setText('tex-current-meta', `${texState.segments.length} 段 · 判重中…`);
    const similar = await apiJson(`${API_PREFIX}/similar`, {
      method: 'POST',
      body: { items: texState.segments.map((segment) => ({ key: String(segment.index), tex: segment.body })), threshold: 0.8 }
    });
    if (similar.ok === true) {
      texState.matches = similar.matches ?? {};
      renderTexSegments();
      setText('tex-current-meta', `${texState.segments.length} 段 · 判重完成`);
    }
  }

  function renderTexSegments() {
    const list = $('#tex-segment-list');
    if (!list) return;
    if (texState.segments.length === 0) {
      list.innerHTML = '<p class="collect-empty-note">选择左侧一个 TeX 文件。</p>';
      const button = $('#tex-import'); if (button) button.disabled = true;
      return;
    }
    list.innerHTML = texState.segments.map((segment) => {
      const selected = texState.selected.has(segment.index);
      const hits = texState.matches[String(segment.index)] ?? [];
      const dup = hits.length > 0 ? `<span class="dup-badge">疑似 ${escapeHtml(hits[0].id)} · ${(hits[0].score * 100).toFixed(0)}%</span>` : '';
      const tex = String(segment.body ?? '');
      const wrapped = tex.includes('\\begin{djyproblem}') ? tex : `\\begin{djyproblem}\n${tex}\n\\end{djyproblem}`;
      return `<article class="tex-segment-card${selected ? ' is-selected' : ''}">
        <label class="tex-segment-top"><input type="checkbox" data-tex-segment="${segment.index}"${selected ? ' checked' : ''}><strong>第 ${segment.index + 1} 段</strong><span class="tag tag--type">${escapeHtml(segment.type || '未判')}</span>${dup}</label>
        <div class="tex-segment-preview">${renderQuestionBody({ id: `tex-${segment.index}`, excerpt: '' }, wrapped)}</div>
      </article>`;
    }).join('');
    const button = $('#tex-import'); if (button) button.disabled = texState.selected.size === 0;
    setText('tex-current-meta', `${texState.segments.length} 段 · 已选 ${texState.selected.size}`);
  }

  async function importTexSegments() {
    if (!texState.scan || !texState.file || texState.selected.size === 0) return;
    texNotice('正在导入…');
    const meta = {
      track: $('#tex-track')?.value ?? '',
      stage: $('#tex-stage')?.value ?? '',
      difficulty: $('#tex-difficulty')?.value ? Number($('#tex-difficulty').value) : null,
      source: $('#tex-source')?.value.trim() || undefined
    };
    const result = await apiJson(`${API_PREFIX}/tex-import`, {
      method: 'POST',
      body: { dir: texState.scan.dir, file: texState.file.file, indices: [...texState.selected], meta }
    });
    if (result.ok !== true) {
      texNotice(result.message || '导入失败', true);
      return;
    }
    const created = Array.isArray(result.created) ? result.created.length : (result.createdCount ?? 0);
    const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0;
    const failed = Array.isArray(result.failed) ? result.failed.length : 0;
    texNotice(`导入完成：新建 ${created} 份${skipped ? `，跳过 ${skipped} 份重复` : ''}${failed ? `，失败 ${failed} 份` : ''}`);
    showToast(`TeX 导入完成 · ${created} 份草稿`);
    configCache = null;
    refreshDashboard({ silent: true });
    intakeRefreshDrafts({ open: true });
  }

  function initTex() {
    if (!texState.initialized) texState.initialized = true;
    const track = $('#tex-track');
    const stage = $('#tex-stage');
    if (track && stage && stage.options.length <= 1) {
      const options = INTAKE_STAGES[track.value] ?? [];
      stage.innerHTML = ['<option value="">未标</option>', ...options.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)].join('');
    }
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
    setText('recent-subtitle', today === null || today === undefined ? '今天 · — 题' : `今天 · ${today} 题`);
    if (items.length === 0) {
      list.innerHTML = '<li><span class="recent-id">—</span><span class="recent-title">还没有入库记录</span><span class="recent-time">—</span></li>';
      return;
    }
    list.innerHTML = items.slice(0, 5).map((item) => `
      <li>
        <span class="recent-id">${escapeHtml(item.id ?? '—')}</span>
        <span class="recent-title">${escapeHtml(`${item.type || '题目'} · ${item.excerpt || item.source || ''}`.slice(0, 54))}</span>
        <span class="recent-time">${escapeHtml(relativeTime(item.updated || item.created))}</span>
      </li>`).join('');
  }

  async function refreshDashboard(options = {}) {
    const [config, items, knowledge] = await Promise.all([
      getConfigData(options.force === true),
      apiJson(`${API_PREFIX}/items?page=1&pageSize=1`),
      apiJson(`${API_PREFIX}/knowledge-points`)
    ]);

    if (config.ok === true) {
      const stats = config.stats ?? {};
      const total = Number.isFinite(Number(stats.bank)) ? Number(stats.bank) : (items.ok === true ? Number(items.total) : null);
      applyTotal(total);
      const builds = Number.isFinite(Number(stats.builds)) ? Number(stats.builds) : null;
      setStatValue('stat-builds', builds, '份');
      const recentBuilds = Array.isArray(stats.recentBuilds) ? stats.recentBuilds : [];
      setText('stat-build-detail', recentBuilds.length > 0 ? `最近：${recentBuilds[0]}` : (builds === null ? '需重启 DSH 加载统计' : '还没有导出工程'));
      const inbox = Number(stats.inbox) || 0;
      let draftsTotal = Number.isFinite(Number(stats.drafts)) ? Number(stats.drafts) : null;
      let pendingDrafts = Number.isFinite(Number(stats.pendingDrafts)) ? Number(stats.pendingDrafts) : null;
      if (draftsTotal === null || pendingDrafts === null) {
        const list = await apiJson(`${API_PREFIX}/drafts`);
        const listDrafts = list.ok === true && Array.isArray(list.drafts) ? list.drafts : [];
        if (draftsTotal === null) draftsTotal = listDrafts.length;
        if (pendingDrafts === null) pendingDrafts = listDrafts.filter((draft) => draft.committed === null || draft.committed === undefined).length;
      }
      dashboardStats = { inbox, drafts: draftsTotal, pendingDrafts };
      const pending = inbox + pendingDrafts;
      setStatValue('stat-inbox', pending, '题');
      setText('stat-drafts', draftsTotal);
      setText('stat-inbox-files', inbox);
      setText('stat-inbox-detail', pending === 0 ? '没有待入库内容' : `${pendingDrafts} 份待整理${inbox > 0 ? ` · ${inbox} 个 inbox 文件` : ''}`);
      const draftNote = $('#stat-drafts');
      if (draftNote) draftNote.title = `草稿共 ${draftsTotal} 份，其中待整理 ${pendingDrafts} 份`;
      const progress = $('#stat-inbox-progress i');
      if (progress) progress.style.width = `${pending === 0 ? 0 : 100}%`;
      const week = Number.isFinite(Number(stats.week)) ? Number(stats.week) : null;
      const today = Number.isFinite(Number(stats.today)) ? Number(stats.today) : null;
      setText('stat-week', week ?? '—');
      setText('stat-today', today ?? '—');
      setText('home-today', today ?? '—');
      setText('quick-drafts-count', pendingDrafts);
      setText('quick-drafts-desc', pendingDrafts);
      const quickDraftText = $('#quick-drafts-text');
      if (quickDraftText) quickDraftText.textContent = pendingDrafts === 0
        ? '暂无待整理草稿；可在入库页新建，或从收集箱采集。'
        : `还有 ${pendingDrafts} 份草稿等待校对与入库。`;
      const navInbox = $('#nav-inbox-count');
      if (navInbox) {
        navInbox.textContent = String(inbox);
        navInbox.hidden = inbox === 0;
      }
      const navIntake = $('#nav-intake-count');
      if (navIntake) {
        navIntake.textContent = String(pendingDrafts);
        navIntake.hidden = pendingDrafts === 0;
      }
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
      setStatValue('stat-inbox', null, '题');
      setText('stat-build-detail', '—');
      setText('stat-inbox-detail', '—');
      setText('stat-drafts', '—');
      setText('stat-inbox-files', '—');
      setText('quick-drafts-count', '—');
      setText('quick-drafts-desc', '—');
      const quickDraftText = $('#quick-drafts-text');
      if (quickDraftText) quickDraftText.textContent = '待整理草稿数量暂不可用。';
      const navInbox = $('#nav-inbox-count');
      if (navInbox) navInbox.hidden = true;
      const navIntake = $('#nav-intake-count');
      if (navIntake) navIntake.hidden = true;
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

    const draftsNode = $('#data-drafts');
    if (draftsNode) {
      if (Number.isFinite(Number(data.stats?.drafts))) {
        draftsNode.textContent = `drafts/ · ${Number(data.stats.drafts)} 份`;
      } else {
        apiJson(`${API_PREFIX}/drafts`).then((result) => {
          draftsNode.textContent = result.ok === true && Array.isArray(result.drafts)
            ? `drafts/ · ${result.drafts.length} 份`
            : '—';
        });
      }
    }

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
      quick.innerHTML = `<i class="dot ${tone}"></i>glm-ocr · ${running ? ocrLabel : '未连接'}`;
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
      externalProviders = result.providers;
      populateCollectModels();
      renderExternalProviders();
      return result;
    }
    externalProviders = [];
    populateCollectModels();
    renderExternalProviders(result.message || '宿主还没有外部模型接口，重启 DSH 后再试');
    if (options.silent !== true) showToast(result.message || '外部模型读取失败');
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
    return $$('#palette-list .palette-item').filter((item) => !item.classList.contains('is-hidden'));
  }

  function setPaletteActive(index) {
    const items = visiblePaletteItems();
    if (!items.length) return;
    paletteActive = (index + items.length) % items.length;
    $$('#palette-list .palette-item').forEach((item) => item.classList.remove('is-active'));
    items[paletteActive].classList.add('is-active');
  }

  function filterPalette(term) {
    const needle = term.trim().toLowerCase();
    $$('#palette-list .palette-item').forEach((item) => {
      const haystack = item.textContent.toLowerCase();
      item.classList.toggle('is-hidden', needle !== '' && !haystack.includes(needle));
    });
    paletteActive = 0;
    setPaletteActive(0);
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

    if (command === 'new-collect') {
      navigate('inbox');
      setInboxTab('manual');
      return;
    }

    if (command === 'new-tex') {
      navigate('inbox');
      setInboxTab('tex');
      return;
    }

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
        navigate(goto.dataset.goto);
        if (goto.dataset.inboxTab) setInboxTab(goto.dataset.inboxTab);
        return;
      }

      const inboxTab = event.target.closest('[data-inbox-tab]');
      if (inboxTab) {
        setInboxTab(inboxTab.dataset.inboxTab);
        return;
      }

      const space = event.target.closest('[data-space]');
      if (space) {
        navigate(space.dataset.space);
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
        loadBank();
      });
    }

    $('.bank-filters')?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      const set = state.filters[input.name];
      if (!set) return;
      if (input.checked) set.add(input.value);
      else set.delete(input.value);
      state.bank.page = 1;
      loadBank();
    });

    const reset = $('#filter-reset');
    if (reset) {
      reset.addEventListener('click', () => {
        state.filters = { type: 'all', diff: new Set(), stage: new Set(), source: new Set(), kind: new Set(), review: new Set(), knowledge: new Set(), search: '' };
        state.bank.page = 1;
        if (search) search.value = '';
        loadBank();
        showToast('筛选已重置');
      });
    }

    const showAnswers = $('#show-answers');
    if (showAnswers) {
      showAnswers.addEventListener('change', () => {
        state.showAnswers = showAnswers.checked;
        renderBank();
      });
    }

    const selectAll = $('#select-all');
    if (selectAll) {
      selectAll.addEventListener('change', () => {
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

    $('#bank-page-size')?.addEventListener('change', (event) => {
      state.bank.pageSize = Math.max(1, Math.min(100, Number(event.target.value) || 10));
      state.bank.page = 1;
      loadBank();
    });

    const jumpToPage = () => {
      const input = $('#bank-jump');
      if (!input) return;
      const page = Math.max(1, Math.min(state.bank.pages, Math.trunc(Number(input.value) || 1)));
      input.value = '';
      state.bank.page = page;
      loadBank();
    };
    $('#bank-jump-go')?.addEventListener('click', jumpToPage);
    $('#bank-jump')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); jumpToPage(); }
    });

    $('#bank-pager-btns')?.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-page]');
      if (!button || button.disabled) return;
      const page = Number(button.dataset.page);
      if (!Number.isFinite(page) || page < 1 || page > state.bank.pages) return;
      state.bank.page = page;
      loadBank();
      $('#viewport')?.scrollTo({ top: 0, behavior: 'smooth' });
    });

    const bankList = $('#bank-list');
    if (bankList) {
      bankList.addEventListener('click', (event) => {
        if (event.target.closest('[data-bank-retry]')) {
          loadBank();
          return;
        }
        const edit = event.target.closest('[data-edit-meta]');
        if (edit) {
          openMetaEditor(edit.dataset.editMeta);
          return;
        }
        if (event.target.closest('a') || event.target.closest('.q-check')) return;
        const card = event.target.closest('.q-card');
        if (card) toggleCart(card.dataset.id);
      });

      bankList.addEventListener('change', (event) => {
        const input = event.target.closest('input[data-select]');
        if (!input) return;
        toggleCart(input.dataset.select, input.checked);
      });
    }

    // 抽屉
    $('#cart-open')?.addEventListener('click', () => openDrawer('cart'));
    $('#export-open')?.addEventListener('click', () => openDrawer('export'));
    $('#cart-launcher')?.addEventListener('click', () => openDrawer('cart'));
    $('#drawer-close')?.addEventListener('click', () => closeDrawer());
    $('#drawer-scrim')?.addEventListener('click', () => closeDrawer());

    $$('[data-drawer-tab]').forEach((button) => {
      button.addEventListener('click', () => setDrawerTab(button.dataset.drawerTab));
    });

    $('#cart-clear')?.addEventListener('click', clearCart);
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
    syncGroupLabel();

    $('#export-run')?.addEventListener('click', async () => {
      if (state.cart.size === 0) {
        setDrawerTab('cart');
        showToast('先勾选几道题，再导出工程');
        return;
      }
      const button = $('#export-run');
      const node = $('#export-result');
      if (node) {
        node.hidden = true;
        node.innerHTML = '';
        node.className = 'export-result';
      }
      button.disabled = true;
      const restore = setLoading(button, $('#paper-compile')?.checked ? '导出并编译…' : '导出中…');
      const body = {
        ids: [...state.cart],
        title: $('#paper-title')?.value.trim() || '物理题库导出',
        printAnswer: $('#paper-answer')?.checked === true,
        groupBy: paperGroup?.value || 'none',
        compile: $('#paper-compile')?.checked === true,
        open: $('#paper-open')?.checked === true,
        clean: true
      };
      const result = await buildProject(body);
      restore();
      button.disabled = state.cart.size === 0;
      showExportResult(result);
      if (result.ok === true) {
        showToast(`已导出 ${result.count} 题`);
        configCache = null;
        refreshDashboard({ silent: true });
      } else {
        showToast(result.message || '导出失败');
      }
    });

    // 手动采集
    const drop = $('#manual-drop');
    const fileInput = $('#manual-file');
    const pick = $('#manual-pick');

    const openFilePicker = () => fileInput?.click();
    drop?.addEventListener('click', (event) => {
      if (event.target === fileInput || event.target.closest('#manual-file')) return;
      openFilePicker();
    });
    drop?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openFilePicker();
      }
    });
    pick?.addEventListener('click', openFilePicker);
    fileInput?.addEventListener('change', () => handleFiles(fileInput.files));

    ['dragenter', 'dragover'].forEach((name) => {
      drop?.addEventListener(name, (event) => {
        event.preventDefault();
        drop.classList.add('is-over');
      });
    });
    ['dragleave', 'drop'].forEach((name) => {
      drop?.addEventListener(name, (event) => {
        event.preventDefault();
        drop.classList.remove('is-over');
      });
    });
    drop?.addEventListener('drop', (event) => {
      handleFiles(event.dataTransfer?.files);
    });

    document.addEventListener('paste', (event) => {
      if (state.space !== 'inbox' || state.inboxTab !== 'manual') return;
      const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return;
      handleFiles(files);
    });

    $('#manual-run')?.addEventListener('click', runManual);
    $('#tex-run')?.addEventListener('click', runTex);

    $('#intake-tex-sample')?.addEventListener('click', () => {
      const source = $('#tex-source');
      if (source) source.value = SAMPLE_TEX;
      showToast('示例已填入，可直接解析');
    });

    $('#tex-file-btn')?.addEventListener('click', (event) => {
      if (event.target === $('#tex-file')) return;
      $('#tex-file')?.click();
    });
    $('#tex-file')?.addEventListener('change', () => {
      const file = $('#tex-file')?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const source = $('#tex-source');
        if (source) source.value = String(reader.result || '');
        showToast(`${file.name} 已载入`);
      };
      reader.readAsText(file, 'utf-8');
    });

    document.addEventListener('click', (event) => {
      const queue = event.target.closest('[data-queue]');
      if (!queue) return;
      navigate('intake');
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
    $('#about-check')?.addEventListener('click', () => showToast('当前已是最新预览版 · 0.1.0'));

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
  /* 初始化                                                             */
  /* ------------------------------------------------------------------ */

  function init() {
    initScene();
    restoreCart();
    renderPoem(0);
    window.setInterval(rotatePoem, POEM_INTERVAL_MS);
    tickClock();
    window.setInterval(tickClock, 1000);

    loadBank();
    renderQueue();
    syncCartUI();
    setDrawerTab('cart');
    setInboxTab('manual');
    updateCounts();

    const initial = parseHash();
    navigate(initial, { fromHash: true });

    bindEvents();
    bindIntakeEvents();
    bindCollectEvents();
    intakeInit();
    initCollect();
    initTex();
    refreshDashboard({ silent: true });
    refreshEnvironment({ silent: true });
    refreshOllama({ silent: true });
    loadExternalProviders({ silent: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
