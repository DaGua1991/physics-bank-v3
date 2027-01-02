/* 首页「题目核对」卡片：随机抽 5 道未核对题 → 一键进入编辑框逐题核对保存 → 进度条。
   复核状态以 meta.yml 的 review 字段为准（后端只读接口，写入走既有 items/update）。 */
(() => {
  'use strict';

  const API = '/physics-bank-v2/review-card';
  const STORE_KEY = 'pb3.review-card.batch.v1';
  const COUNT = 5;

  const state = { items: [], summary: null, busy: false, loaded: false, error: '' };
  let syncTimer = 0;

  const $ = (selector, root = document) => root.querySelector(selector);
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function readStored() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORE_KEY) || 'null');
      return raw && Array.isArray(raw.ids) ? raw.ids.map(String).filter(Boolean).slice(0, COUNT) : [];
    } catch { return []; }
  }

  function store(ids) {
    try {
      if (Array.isArray(ids) && ids.length > 0) window.localStorage.setItem(STORE_KEY, JSON.stringify({ ids, at: new Date().toISOString() }));
      else window.localStorage.removeItem(STORE_KEY);
    } catch { /* localStorage 不可用时忽略 */ }
  }

  async function api(pathname, options = {}) {
    const response = await fetch(`${API}${pathname}`, {
      method: options.method || 'GET',
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok !== true) throw new Error(data.error || data.message || `HTTP ${response.status}`);
    return data;
  }

  function applySummary(summary) {
    state.summary = summary && typeof summary === 'object' ? summary : null;
  }

  function render() {
    const list = $('#review-list');
    const card = $('#review-card');
    const refreshBtn = $('#review-refresh');
    const openBtn = $('#review-open-all');
    const label = $('#review-progress-label');
    const pct = $('#review-progress-pct');
    const bar = $('#review-progress-bar');
    const progress = $('#review-progress');

    const summary = state.summary;
    const total = Number(summary?.total) || 0;
    const checked = Number(summary?.checked) || 0;
    const percent = Number(summary?.percent) || 0;
    const complete = summary?.complete === true;
    const empty = summary?.empty === true || (summary !== null && total === 0);
    const failed = state.error !== '';
    const clamped = complete ? 100 : Math.max(0, Math.min(100, percent));

    if (card) card.classList.toggle('is-complete', complete);
    if (progress) progress.setAttribute('aria-valuenow', String(clamped));
    if (bar) bar.style.width = `${clamped}%`;

    if (label) {
      label.textContent = failed && !summary ? '核对数据读取失败'
        : empty ? '暂无可核对题目'
          : complete ? '全部完成'
            : summary ? `已核对 ${checked} / ${total}` : '读取中…';
    }
    if (pct) {
      pct.textContent = failed && !summary ? '—'
        : empty ? '—'
          : complete ? `${total} / ${total} · 100%`
            : summary ? `${percent.toFixed(1)}%` : '—';
    }

    if (refreshBtn) refreshBtn.disabled = state.busy || empty || complete;
    if (openBtn) openBtn.disabled = state.busy || state.items.length === 0 || complete || empty;

    if (!list) return;
    if (failed && state.items.length === 0) {
      list.innerHTML = '<li class="review-empty">核对数据读取失败，点刷新重试</li>';
    } else if (empty) {
      list.innerHTML = '<li class="review-empty">题库为空，暂无可核对题目</li>';
    } else if (complete) {
      list.innerHTML = '<li class="review-empty">全部完成</li>';
    } else if (state.items.length === 0) {
      list.innerHTML = `<li class="review-empty">${summary ? '当前批次已核对完 · 点刷新抽取下一批' : '读取中…'}</li>`;
    } else {
      list.innerHTML = state.items.map((item) => `<li class="review-row"><span class="review-id" title="${escapeHtml(item.id)}">${escapeHtml(item.id)}</span><span class="review-type">${escapeHtml(item.type || '—')}</span></li>`).join('');
    }
  }

  async function fetchSummary() {
    const data = await api('/summary');
    applySummary(data.summary ?? data);
  }

  async function draw(exclude) {
    const data = await api('/draw', {
      method: 'POST',
      body: { count: COUNT, exclude: Array.isArray(exclude) ? exclude : [] }
    });
    state.items = Array.isArray(data.items) ? data.items : [];
    store(state.items.map((item) => item.id));
    applySummary(data.summary);
  }

  async function validate(ids) {
    const data = await api('/validate', { method: 'POST', body: { ids } });
    state.items = Array.isArray(data.items) ? data.items : [];
    store(state.items.map((item) => item.id));
    applySummary(data.summary);
  }

  async function boot() {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    render();
    try {
      await fetchSummary();
      if (state.summary?.complete === true || state.summary?.empty === true) {
        state.items = [];
        store([]);
      } else {
        const stored = readStored();
        if (stored.length > 0) {
          await validate(stored);
          if (state.items.length === 0 && state.summary?.complete !== true) await draw([]);
        } else {
          await draw([]);
        }
      }
      state.loaded = true;
    } catch (error) {
      state.error = String(error?.message ?? error);
      state.loaded = false;
    } finally {
      state.busy = false;
      render();
    }
  }

  async function refresh() {
    if (state.busy) return;
    if (!state.loaded) { await boot(); return; }
    state.busy = true;
    state.error = '';
    render();
    try {
      await draw(state.items.map((item) => item.id));
      state.loaded = true;
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function sync() {
    if (state.busy) { scheduleSync(260); return; }
    if (!state.loaded) { await boot(); return; }
    state.busy = true;
    state.error = '';
    render();
    try {
      const ids = state.items.map((item) => item.id);
      if (ids.length === 0) await fetchSummary();
      else await validate(ids);
      state.loaded = true;
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.busy = false;
      render();
    }
  }

  function scheduleSync(delay = 180) {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => { void sync(); }, delay);
  }

  function bind() {
    const refreshBtn = $('#review-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => { void (state.loaded ? refresh() : boot()); });
    const openBtn = $('#review-open-all');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        if (state.items.length === 0) return;
        const ids = state.items.map((item) => item.id);
        if (typeof window.__pbOpenReviewModal === 'function') window.__pbOpenReviewModal(ids, ids[0]);
        else console.warn('[review-card] 编辑框入口未就绪');
      });
    }
    // 任一处保存（本卡片核对保存 / 题库其他位置编辑）后同步进度与当前批次
    window.addEventListener('pb3:item-saved', () => scheduleSync());
    window.addEventListener('focus', () => { if (state.loaded) scheduleSync(260); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.loaded) scheduleSync(260); });
  }

  function start() {
    if (!$('#review-card')) return;
    bind();
    void boot();
  }

  function startWhenAllowed() {
    // CR-21（M9）：题目核对是管理员工作流。v4 模式等登录完成且仅管理员启动；
    // 纯 v3（无 __PB4_GATE__）立即启动，行为不变。
    const gate = window.__PB4_GATE__;
    if (gate && gate.ready) {
      Promise.resolve(gate.ready).then((user) => { if (user && user.role === 'admin') start(); }, () => {});
      return;
    }
    start();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startWhenAllowed, { once: true });
  else startWhenAllowed();
})();
