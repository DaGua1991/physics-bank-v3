/*
 * 物理题库 v3 · 全局 AI / 长任务进度跟踪器
 *
 * 职责：
 *  - 统一登记任务、统一轮询 GET /physics-bank-v2/jobs/:id（1s，隐藏页暂停，错误退避）
 *  - 统一进度弹窗 #ai-progress-modal（可最小化到右下角悬浮条 #ai-progress-dock）
 *  - 批量任务按 group 合并为一个汇总弹窗（完成 x/y + 子任务列表）
 *  - localStorage 只存任务指针（pb.ai.jobs.v1），刷新/重进后校验并恢复
 *
 * 本文件是经典脚本（非 module），在 app.js 之前加载，暴露 window.PBJobTracker；
 * 业务模块通过 registerSource(source, driver) 注入「查看结果」与恢复后的状态同步。
 */
(function () {
  'use strict';

  const API_V2 = '/physics-bank-v2';
  const STORAGE_KEY = 'pb.ai.jobs.v1';
  const POLL_MS = 1000;
  const KEEP_TERMINAL_MS = 10 * 60 * 1000;
  const AUTO_CLOSE_DELAY_MS = 550;
  const TERMINAL = new Set(['done', 'failed', 'cancelled', 'partial']);
  const ACTIVE_POLL_STATUSES = new Set(['pending', 'queued', 'running', 'waiting-user', 'waiting-figures', 'waiting-pdf']);

  const tasks = new Map();   // key -> task
  const groups = new Map();  // groupId -> group
  const drivers = new Map(); // source -> driver

  let view = null;           // { type: 'task' | 'group', key }
  let modalOpen = false;
  let lastModalViewKey = '';
  let lastFooterSig = '';
  let lastHeaderViewKey = '';
  let seq = 0;
  let lastFocus = null;
  let toastBridge = null;
  let restoreStarted = false;
  let tickTimer = 0;
  let dockParked = null;
  let dockParkedCloseHandler = null;

  /* ------------------------------------------------------------------ */
  /* 小工具                                                              */
  /* ------------------------------------------------------------------ */

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value ?? {})); } catch { return {}; }
  }

  function normalizeStatus(status) {
    const raw = String(status ?? '').trim();
    if (raw === 'error') return 'failed';
    if (raw === 'finished') return 'done';
    if (raw === '') return 'running';
    return raw;
  }

  function isTerminalStatus(status) { return TERMINAL.has(status); }

  function jobPercent(job) {
    const raw = job && typeof job.progress === 'object' && job.progress !== null ? job.progress.percent : job?.percent ?? job?.progress;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function jobStage(job) {
    return String(job?.stage || (job && typeof job.progress === 'object' && job.progress !== null ? job.progress.stage : '') || '');
  }

  function formatElapsed(ms) {
    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function parseTime(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
    const t = Date.parse(String(value ?? ''));
    return Number.isFinite(t) ? t : 0;
  }

  function notify(text) {
    if (!text) return;
    if (typeof toastBridge === 'function') { try { toastBridge(String(text)); return; } catch { /* ignore */ } }
    try { window.dispatchEvent(new CustomEvent('pb:tracker-toast', { detail: { text: String(text) } })); } catch { /* ignore */ }
  }

  async function fetchJson(url, options = {}) {
    const init = {
      method: options.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json', ...(options.headers || {}) }
    };
    if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.signal) init.signal = options.signal;
    let res;
    try { res = await fetch(url, init); }
    catch (error) { return { ok: false, status: 0, code: 'network', error: `网络连接失败：${error?.message ?? error}` }; }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      return {
        ...(data && typeof data === 'object' ? data : {}),
        ok: false,
        status: res.status,
        code: data?.code || `http-${res.status}`,
        error: data?.error || data?.message || `HTTP ${res.status}`
      };
    }
    return data && typeof data === 'object' ? { ...data, ok: true, status: res.status } : { ok: true, status: res.status };
  }

  /* ------------------------------------------------------------------ */
  /* 任务登记                                                            */
  /* ------------------------------------------------------------------ */

  function ensureGroup(task, options = {}) {
    const id = task.group;
    if (!id) return null;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        title: String(options.groupTitle || task.groupTitle || task.title || '批量任务'),
        kind: String(options.groupKind || task.groupKind || '批量任务'),
        total: Math.max(1, Number(options.groupTotal) || Number(task.groupTotal) || 1),
        closed: false,
        cancelRequested: false,
        restoredPartial: false,
        createdAt: Date.now(),
        viewResult: typeof options.groupViewResult === 'function' ? options.groupViewResult : null
      };
      groups.set(id, group);
    } else {
      if (options.groupTitle || task.groupTitle) group.title = String(options.groupTitle || task.groupTitle);
      if (options.groupKind || task.groupKind) group.kind = String(options.groupKind || task.groupKind);
      if (Number(options.groupTotal)) group.total = Math.max(group.total, Number(options.groupTotal));
      if (typeof options.groupViewResult === 'function') group.viewResult = options.groupViewResult;
    }
    return group;
  }

  function begin(options = {}) {
    const source = String(options.source || 'task');
    const key = String(options.key || `${source}-${Date.now().toString(36)}-${(seq += 1)}`);
    const existing = tasks.get(key);
    if (existing && !existing.settled) return makeHandle(existing);
    const now = Date.now();
    const task = {
      key,
      id: String(options.id || ''),
      title: String(options.title || '任务'),
      kind: String(options.kind || '任务'),
      source,
      context: cloneJson(options.context || {}),
      group: String(options.group || ''),
      groupTitle: String(options.groupTitle || ''),
      groupTotal: Number(options.groupTotal) || 0,
      groupKind: String(options.groupKind || ''),
      status: options.status ? normalizeStatus(options.status) : 'pending',
      stage: String(options.stage || (options.status ? '' : '提交中…')),
      percent: options.percent !== undefined && options.percent !== null && Number.isFinite(Number(options.percent)) ? Math.max(0, Math.min(100, Number(options.percent))) : null,
      indeterminate: options.indeterminate !== undefined ? options.indeterminate === true : options.percent === undefined,
      error: null,
      job: null,
      createdAt: now,
      startedAt: options.startedAt || now,
      finishedAt: 0,
      cancelable: false,
      cancelRequested: false,
      cancelError: '',
      persist: options.persist !== false,
      restored: false,
      settled: false,
      dismissOnSettle: false,
      failures: 0,
      nextPollAt: 0,
      polling: false,
      pollError: '',
      callbacks: {
        onProgress: typeof options.onProgress === 'function' ? options.onProgress : null,
        onDone: typeof options.onDone === 'function' ? options.onDone : null,
        onFail: typeof options.onFail === 'function' ? options.onFail : null,
        onCancelled: typeof options.onCancelled === 'function' ? options.onCancelled : null,
        onSettled: typeof options.onSettled === 'function' ? options.onSettled : null,
        viewResult: typeof options.viewResult === 'function' ? options.viewResult : null,
        retry: typeof options.retry === 'function' ? options.retry : null
      },
      autoOpen: options.autoOpen !== false,
      autoClose: options.autoClose !== undefined ? options.autoClose : undefined,
      pollFn: typeof options.pollFn === 'function' ? options.pollFn : null,
      cancelFn: typeof options.cancelFn === 'function' ? options.cancelFn : null,
      summaryFn: typeof options.summary === 'function' ? options.summary : null,
      waiters: []
    };
    tasks.set(key, task);
    if (task.group) ensureGroup(task, options);
    if (task.status === 'queued' || task.status === 'running') task.cancelable = options.cancelable !== false;
    if (options.job) {
      applyJob(task, options.job);
      if (task.autoOpen) autoOpenFor(task);
      persist();
      renderAll();
    } else {
      if (task.autoOpen) autoOpenFor(task);
      persist();
      renderAll();
    }
    return makeHandle(task);
  }

  function makeHandle(task) {
    return {
      task,
      get key() { return task.key; },
      get id() { return task.id; },
      attach(job) {
        if (!job || !job.id) throw new Error('任务缺少 id');
        task.id = String(job.id);
        if (task.settled) return task;
        if (!isTerminalStatus(normalizeStatus(job.status))) {
          try { task.callbacks.onProgress?.(job, task); } catch (error) { console.error('[PBJobTracker] onProgress 失败', error); }
        }
        applyJob(task, job);
        return task;
      },
      update(partial = {}) {
        if (task.settled) return;
        if (partial.stage !== undefined) task.stage = String(partial.stage);
        if (partial.percent !== undefined) { task.percent = partial.percent === null ? null : Number(partial.percent); task.indeterminate = partial.percent === null; }
        if (partial.indeterminate !== undefined) task.indeterminate = partial.indeterminate === true;
        if (partial.title !== undefined) task.title = String(partial.title);
        renderAll();
      },
      fail(error) {
        if (task.settled) return;
        task.error = String(error?.message ?? error ?? '任务失败');
        settle(task, { id: task.id, status: 'failed', error: task.error });
      },
      cancel() { return cancelTask(task); },
      dismiss() { dismissTask(task); },
      get promise() {
        return new Promise((resolve) => {
          if (task.settled) resolve({ status: task.status, job: task.job, task });
          else task.waiters.push(resolve);
        });
      }
    };
  }

  function track(options = {}) {
    return begin(options);
  }

  function taskDriver(task) { return drivers.get(task.source) || null; }

  function autoOpenFor(task) {
    if (task.group) {
      const sameGroupView = view && view.type === 'group' && view.key === task.group;
      if (sameGroupView) {
        // 同一批量的后续子任务：弹窗开着就保持安静，已最小化也不再抢弹窗
        if (!modalOpen) return;
        return;
      }
      view = { type: 'group', key: task.group };
      openModal();
      return;
    }
    view = { type: 'task', key: task.key };
    openModal();
  }

  /* ------------------------------------------------------------------ */
  /* 任务状态推进                                                        */
  /* ------------------------------------------------------------------ */

  function applyJob(task, job) {
    if (!job || task.settled) return;
    const status = normalizeStatus(job.status ?? task.status);
    const percent = jobPercent(job);
    const stage = jobStage(job);
    if (job.id && !task.id) task.id = String(job.id);
    task.job = { ...(task.job || {}), ...job };
    task.status = status;
    if (stage) task.stage = stage;
    if (task.source === 'intake' && job.batchId) task.context = { ...task.context, batchId: job.batchId };
    if (isTerminalStatus(status)) {
      if (status === 'done' || status === 'partial') task.percent = 100;
      else if (percent !== null) task.percent = percent;
      task.indeterminate = false;
      if (job.error) task.error = String(job.error);
      settle(task, job);
      return;
    }
    task.percent = percent;
    task.indeterminate = percent === null;
    task.cancelable = Boolean(job.capabilities?.cancel) && !task.cancelRequested;
    task.nextPollAt = Date.now() + POLL_MS;
    task.failures = 0;
    task.pollError = '';
    try { task.callbacks.onProgress?.(job, task); } catch (error) { console.error('[PBJobTracker] onProgress 失败', error); }
    // 结构未变（仍活跃）：只刷新数值与列表文字
    updateLive();
    persist();
    if (modalOpen && view && !viewStillValid()) { renderAll(); return; }
  }

  function settle(task, job) {
    if (task.settled) return;
    task.settled = true;
    task.cancelRequested = false;
    task.cancelable = false;
    task.indeterminate = false;
    if (job && job.id) task.job = { ...(task.job || {}), ...job };
    if (task.status === 'done' || task.status === 'partial') task.percent = 100;
    if (!task.finishedAt) {
      const parsed = parseTime(job?.finishedAt) || parseTime(job?.updatedAt);
      task.finishedAt = parsed > 0 ? parsed : Date.now();
    }
    if (job?.error) task.error = String(job.error);
    if (task.source === 'intake' && job?.batchId) task.context = { ...task.context, batchId: job.batchId };
    // 持久化上下文：让刷新后「查看结果」仍可用
    const ctx = task.context || {};
    if (task.job) {
      if (task.source === 'intake' && task.job.batchId && !ctx.batchId) ctx.batchId = task.job.batchId;
      if ((task.source === 'quick-ocr' || task.source === 'quick-ocr-format') && task.job.result?.text && typeof ctx.text !== 'string') ctx.text = String(task.job.result.text).slice(0, 4000);
    }
    task.context = ctx;

    const isDone = task.status === 'done' || task.status === 'partial';
    if (!task.restored) {
      try {
        if (isDone) task.callbacks.onDone?.(job || task.job, task);
        else if (task.status === 'cancelled') task.callbacks.onCancelled?.(job || task.job, task);
        else task.callbacks.onFail?.(job || task.job, task);
      } catch (error) { console.error('[PBJobTracker] 完成回调失败', error); }
      try { task.callbacks.onSettled?.(job || task.job, task); } catch (error) { console.error('[PBJobTracker] onSettled 失败', error); }
    } else {
      const driver = taskDriver(task);
      try { driver?.onSettled?.(task); } catch (error) { console.error('[PBJobTracker] 恢复任务收尾失败', error); }
    }
    resolveWaiters(task);
    if (task.dismissOnSettle) {
      tasks.delete(task.key);
      if (task.group && tasksOfGroup(task.group).length === 0) groups.delete(task.group);
      if (view && view.type === 'task' && view.key === task.key) view = null;
      if (view && view.type === 'group' && task.group && view.key === task.group && tasksOfGroup(task.group).length === 0) view = null;
    }
    recomputeGroups();
    persist();
    renderAll();
    scheduleAutoClose(task);
  }

  /** 任务结束后是否自动收起进度弹窗（任务级 autoClose 优先，其次来源驱动 driver.autoClose）。 */
  function autoClosePolicy(task) {
    const own = task.autoClose;
    const driver = taskDriver(task);
    const rule = own !== undefined ? own : driver?.autoClose;
    if (typeof rule === 'function') {
      try { return Boolean(rule(task)); } catch (error) { console.error('[PBJobTracker] autoClose 判断失败', error); return false; }
    }
    return rule === true;
  }

  /**
   * 完成/取消后自动关闭正在展示该任务的弹窗并清除任务记录（不留悬浮条残留）。
   * 规则：批量分组始终保留汇总弹窗；失败保留错误提示；后台运行的（弹窗未开/正在看别的任务）不动；
   * 仅当弹窗正在展示该任务时才自动收起，延时期间用户点「查看结果」或切换视图则放弃。
   */
  function scheduleAutoClose(task) {
    if (!task || task.group) return;
    if (!(task.status === 'done' || task.status === 'partial' || task.status === 'cancelled')) return;
    if (!modalOpen || !view || view.type !== 'task' || view.key !== task.key) return;
    if (task.dismissOnSettle) return;
    if (!autoClosePolicy(task)) return;
    const key = task.key;
    window.setTimeout(() => {
      if (tasks.get(key) !== task) return;
      if (!task.settled || task.dismissOnSettle) return;
      if (!modalOpen || !view || view.type !== 'task' || view.key !== key) return;
      dismissTask(task, { silent: true });
      closeDialogQuiet();
      persist();
      renderAll();
    }, AUTO_CLOSE_DELAY_MS);
  }

  function resolveWaiters(task, extra = {}) {
    const list = task.waiters.splice(0, task.waiters.length);
    for (const resolve of list) { try { resolve({ status: task.status, job: task.job, task, ...extra }); } catch { /* ignore */ } }
  }

  function updateLive() {
    if (!modalOpen || !view) { updateDockLive(); return; }
    const root = document.getElementById('ai-progress-modal');
    if (!root) return;
    if (view.type === 'task') {
      const task = tasks.get(view.key);
      if (!task) return;
      const percent = task.percent;
      const pct = root.querySelector('[data-prog-pct]');
      if (pct) pct.textContent = percent === null ? '处理中' : `${Math.round(percent)}%`;
      const bar = root.querySelector('[data-prog-bar]');
      if (bar) {
        bar.classList.toggle('is-indeterminate', task.indeterminate);
        const fill = bar.querySelector('i');
        if (fill) fill.style.width = task.indeterminate ? '38%' : `${Math.max(0, Math.min(100, percent ?? 0))}%`;
        if (percent !== null) bar.setAttribute('aria-valuenow', String(Math.round(percent)));
      }
      const stage = root.querySelector('[data-prog-stage]');
      if (stage) stage.textContent = task.stage || statusText(task);
      const elapsed = root.querySelector('[data-prog-elapsed]');
      if (elapsed) elapsed.textContent = formatElapsed((task.settled ? task.finishedAt : Date.now()) - task.startedAt);
      const meta = root.querySelector('[data-prog-pollnote]');
      if (meta) meta.textContent = task.pollError ? `连接中断，正在重试：${task.pollError}` : '';
      const liveDriver = taskDriver(task);
      if (liveDriver && typeof liveDriver.renderBody === 'function') {
        const body = root.querySelector('#ai-prog-body');
        const bodyKey = typeof liveDriver.bodyKey === 'function' ? String(liveDriver.bodyKey(task)) : '';
        if (body && bodyKey !== body._renderKey) {
          const host = body.querySelector('#ai-prog-items');
          const keepTop = host ? host.scrollTop : 0;
          body.innerHTML = liveDriver.renderBody(task);
          body._renderKey = bodyKey;
          const nextHost = body.querySelector('#ai-prog-items');
          if (nextHost) nextHost.scrollTop = keepTop;
        }
      }
      syncFooterButtons(singleFooter(task));
    } else if (view.type === 'group') {
      const group = groups.get(view.key);
      if (!group) return;
      const info = groupView(group);
      const pct = root.querySelector('[data-prog-pct]');
      if (pct) pct.textContent = group.total > 0 ? `${Math.round(info.percent)}%` : '处理中';
      const bar = root.querySelector('[data-prog-bar]');
      if (bar) {
        const fill = bar.querySelector('i');
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, info.percent))}%`;
        bar.setAttribute('aria-valuenow', String(Math.round(info.percent)));
      }
      const count = root.querySelector('[data-prog-count]');
      if (count) count.textContent = info.countText;
      const elapsed = root.querySelector('[data-prog-elapsed]');
      if (elapsed) elapsed.textContent = formatElapsed((info.terminal ? info.lastFinishedAt : Date.now()) - group.createdAt);
      for (const row of root.querySelectorAll('[data-prog-row]')) {
        const task = tasks.get(row.getAttribute('data-prog-row'));
        if (!task) continue;
        const infoEl = row.querySelector('[data-row-info]');
        if (infoEl) infoEl.textContent = rowInfoText(task);
      }
      syncFooterButtons(groupFooter(group, info));
    }
    updateDockLive();
  }

  function statusText(task) {
    if (task.status === 'pending') return '提交中';
    if (task.status === 'queued') return task.stage || '排队中';
    if (task.status === 'done') return '已完成';
    if (task.status === 'partial') return '部分完成';
    if (task.status === 'failed') return '失败';
    if (task.status === 'cancelled') return '已取消';
    if (task.status.startsWith('waiting')) return task.stage || '等待确认';
    return task.stage || '处理中';
  }

  function rowInfoText(task) {
    if (task.status === 'pending') return '提交中…';
    if (task.settled) {
      if (task.status === 'done' || task.status === 'partial') return '完成';
      if (task.status === 'cancelled') return '已取消';
      return task.error ? `失败：${truncate(task.error, 28)}` : '失败';
    }
    const pct = task.percent;
    const stage = task.stage || (task.status === 'queued' ? '排队中' : '处理中');
    return pct === null || task.indeterminate ? stage : `${stage} · ${Math.round(pct)}%`;
  }

  function truncate(text, len) {
    const s = String(text ?? '');
    return s.length > len ? `${s.slice(0, len - 1)}…` : s;
  }

  function defaultSummary(task) {
    if (task.summaryFn) { try { return String(task.summaryFn(task.job, task) || ''); } catch { return ''; } }
    const job = task.job || {};
    if (typeof job.problemCount === 'number' && job.problemCount > 0) return `${job.problemCount} 题已写入暂存`;
    if (job.result && typeof job.result === 'object') {
      if (typeof job.result.count === 'number') return `已处理 ${job.result.count} 项`;
      if (typeof job.result.applied === 'number') return `已应用 ${job.result.applied} 题${job.result.failed ? `，失败 ${job.result.failed} 题` : ''}`;
      if (typeof job.result.text === 'string') return `${job.result.text.length} 字`;
    }
    if (typeof job.counts?.judgments === 'number') return `${job.counts.judgments} 份判定`;
    return '';
  }

  /* ------------------------------------------------------------------ */
  /* 分组汇总                                                            */
  /* ------------------------------------------------------------------ */

  function tasksOfGroup(groupId) {
    return [...tasks.values()].filter((task) => task.group === groupId);
  }

  function recomputeGroups() {
    for (const group of [...groups.values()]) {
      const list = tasksOfGroup(group.id);
      if (list.length === 0) continue;
      const allSettled = list.every((task) => task.settled);
      if (!group.closed && list.length >= group.total && allSettled) group.closed = true;
      if (!group.closed && group.restoredPartial && allSettled) group.closed = true;
      if (group.closed && !group.closedAt) group.closedAt = Date.now();
    }
  }

  function groupView(group) {
    const list = tasksOfGroup(group.id).sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key));
    const settled = list.filter((task) => task.settled).length;
    const success = list.filter((task) => task.status === 'done' || task.status === 'partial').length;
    const failed = list.filter((task) => task.status === 'failed').length;
    const cancelled = list.filter((task) => task.status === 'cancelled').length;
    const anyActive = list.some((task) => !task.settled) || !group.closed;
    const sum = list.reduce((acc, task) => acc + (task.settled ? (task.status === 'done' || task.status === 'partial' ? 100 : (task.percent ?? 0)) : (task.percent ?? 0)), 0);
    const percent = group.total > 0 ? Math.max(0, Math.min(100, Math.round(sum / group.total))) : 0;
    const terminal = group.closed && list.every((task) => task.settled);
    const lastFinishedAt = list.reduce((acc, task) => Math.max(acc, task.finishedAt || 0), 0) || Date.now();
    const canCancelAny = list.some((task) => !task.settled && task.cancelable && !task.cancelRequested);
    const noteParts = [];
    if (failed) noteParts.push(`失败 ${failed}`);
    if (cancelled) noteParts.push(`已取消 ${cancelled}`);
    const remaining = Math.max(0, group.total - list.length);
    const countText = `完成 ${success + failed + cancelled} / ${group.total}${noteParts.length ? ` · ${noteParts.join(' · ')}` : ''}`;
    return {
      list, settled, success, failed, cancelled, anyActive, terminal, percent, lastFinishedAt,
      canCancelAny, remaining, countText
    };
  }

  function groupViewable(group) {
    if (group.viewResult) return true;
    const list = tasksOfGroup(group.id);
    return list.some((task) => hasViewResult(task));
  }

  function hasViewResult(task) {
    if (task.callbacks.viewResult) return true;
    return Boolean(taskDriver(task)?.viewResult);
  }

  /* ------------------------------------------------------------------ */
  /* 取消 / 重试 / 关闭                                                  */
  /* ------------------------------------------------------------------ */

  async function cancelTask(task) {
    if (!task || task.settled || task.cancelRequested) return;
    if (task.status === 'pending' && !task.id) return;
    task.cancelRequested = true;
    task.cancelable = false;
    task.cancelError = '';
    renderAll();
    try {
      if (task.cancelFn) {
        await task.cancelFn(task);
      } else if (task.id) {
        const res = await fetchJson(`${API_V2}/jobs/${encodeURIComponent(task.id)}/actions/cancel`, { method: 'POST', body: {} });
        if (res.ok !== true) throw new Error(res.error || res.message || '取消失败');
        // 任务被别人（另一入口）取消时，res.job 可能已是 cancelled —— 主动应用一次
        if (res.job) applyJob(task, res.job);
      }
      task.nextPollAt = 0;
      if (!task.settled) { updateLive(); schedulePollSoon(); }
    } catch (error) {
      task.cancelRequested = false;
      task.cancelable = true;
      task.dismissOnSettle = false;
      task.cancelError = String(error?.message ?? error);
      renderAll();
    }
  }

  function cancelGroup(groupId) {
    const group = groups.get(groupId);
    if (!group) return;
    if (group.cancelRequested) return;
    group.cancelRequested = true;
    const list = tasksOfGroup(groupId).filter((task) => !task.settled);
    for (const task of list) { void cancelTask(task); }
    // 还没有子任务的排队项直接视为结束
    if (list.length === 0) finishGroup(groupId, { cancelled: true });
    else renderAll();
  }

  function finishGroup(groupId, options = {}) {
    const group = groups.get(groupId);
    if (!group) return;
    if (options.cancelled) group.cancelRequested = true;
    if (options.note) group.abortedNote = String(options.note);
    group.closed = true;
    if (!group.closedAt) group.closedAt = Date.now();
    recomputeGroups();
    persist();
    renderAll();
  }

  function groupCanceled(groupId) {
    const group = groups.get(groupId);
    return Boolean(group && group.cancelRequested);
  }

  function retryTask(task) {
    const fn = task?.callbacks?.retry;
    if (!fn) return;
    dismissTask(task, { silent: true });
    try { fn(task); } catch (error) { notify(`重试失败：${error?.message ?? error}`); }
  }

  function dismissTask(task, options = {}) {
    if (!task || !task.settled) return;
    tasks.delete(task.key);
    const g = task.group ? groups.get(task.group) : null;
    if (g && tasksOfGroup(g.id).length === 0) groups.delete(g.id);
    if (view && view.type === 'task' && view.key === task.key) view = null;
    if (view && view.type === 'group' && task.group && view.key === task.group && tasksOfGroup(task.group).length === 0) view = null;
    if (!options.silent) { persist(); renderAll(); }
  }

  function dismissGroup(groupId) {
    const list = tasksOfGroup(groupId);
    for (const task of list) {
      if (task.settled) tasks.delete(task.key);
    }
    if (tasksOfGroup(groupId).length === 0) groups.delete(groupId);
    if (view && view.type === 'group' && view.key === groupId) {
      const left = tasksOfGroup(groupId);
      view = left.length ? { type: 'group', key: groupId } : null;
    }
    persist();
    renderAll();
  }

  /* ------------------------------------------------------------------ */
  /* 视图 / 弹窗 / 悬浮条                                                */
  /* ------------------------------------------------------------------ */

  function viewStillValid() {
    if (!view) return false;
    if (view.type === 'task') {
      const task = tasks.get(view.key);
      if (!task) return false;
      if (task.settled && view.type === 'task') { /* stays until dismissed */ }
      return true;
    }
    if (view.type === 'group') return Boolean(groups.get(view.key)) && tasksOfGroup(view.key).length > 0;
    return false;
  }

  function dialogEl() { return document.getElementById('ai-progress-modal'); }
  function dockEl() { return document.getElementById('ai-progress-dock'); }

  function openView(v) {
    view = v;
    openModal();
  }

  function openModal() {
    const dialog = dialogEl();
    if (!dialog) return;
    if (!modalOpen) lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    lastModalViewKey = '';
    lastFooterSig = '';
    lastHeaderViewKey = '';
    modalOpen = true;
    renderAll();
    if (!dialog.open) {
      try { dialog.showModal(); }
      catch { dialog.setAttribute('open', ''); }
    }
    syncDockHost();
    updateDockVisibility();
    // 焦点落到弹窗内主操作（若没有可聚焦按钮，则落到弹窗容器）
    try {
      const primary = dialog.querySelector('.ai-prog-foot [data-ai-action]');
      if (primary) primary.focus({ preventScroll: true });
      else dialog.focus({ preventScroll: true });
    } catch { /* ignore */ }
  }

  function closeDialogQuiet() {
    const dialog = dialogEl();
    if (dialog) {
      if (dialog.open) { try { dialog.close(); } catch { /* ignore */ } }
      dialog.removeAttribute('open');
    }
    modalOpen = false;
    if (lastFocus && typeof lastFocus.focus === 'function' && document.contains(lastFocus)) {
      try { lastFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
    lastFocus = null;
    updateDockVisibility();
  }

  function minimize() {
    if (!modalOpen && !(dialogEl() && dialogEl().open)) { updateDockVisibility(); return; }
    closeDialogQuiet();
    // 若还有其它对话框打开（快速工具 / 编辑框），把悬浮条寄居其中，保证可见可点
    parkDockInsideOverlay();
    renderDock();
    updateDockVisibility();
  }

  /** ESC / 遮罩点击 / 右上角：活跃任务=收起到后台；已结束任务=关闭并移除卡片 */
  function requestClose() {
    if (!view) { minimize(); return; }
    if (view.type === 'task') {
      const task = tasks.get(view.key);
      if (task && task.settled) {
        dismissTask(task);
        closeDialogQuiet();
        renderAll();
        return;
      }
      minimize();
      return;
    }
    if (view.type === 'group') {
      const group = groups.get(view.key);
      const info = group ? groupView(group) : null;
      if (group && info && info.terminal) {
        dismissGroup(group.id);
        closeDialogQuiet();
        renderAll();
        return;
      }
      minimize();
    }
  }

  function performViewResult(task) {
    if (!task) return;
    const cb = task.callbacks.viewResult || taskDriver(task)?.viewResult || null;
    // 先关闭进度弹窗并移除结果卡片，再执行跳转/打开，避免遮挡目标界面
    if (task.group) {
      const group = groups.get(task.group);
      const groupCb = group?.viewResult || cb;
      dismissGroup(task.group);
      closeDialogQuiet();
      if (groupCb) { try { groupCb(task); } catch (e) { console.error(e); } }
      return;
    }
    dismissTask(task);
    closeDialogQuiet();
    if (cb) { try { cb(task); } catch (e) { console.error(e); } }
  }

  function pickViewResultTask(group) {
    const list = tasksOfGroup(group.id).sort((a, b) => a.createdAt - b.createdAt);
    return list.find((task) => task.status === 'done' || task.status === 'partial') || list[0] || null;
  }

  /* ------------------------- 悬浮条的寄居 ------------------------- */

  function openTopDialogs() {
    return [...document.querySelectorAll('dialog[open]')].filter((d) => d.id !== 'ai-progress-modal' && !d.hidden);
  }

  function parkDockInsideOverlay() {
    const dock = dockEl();
    if (!dock) return;
    const top = openTopDialogs().pop();
    if (top) {
      if (dock.parentElement !== top) top.appendChild(dock);
      dock.classList.add('is-parked');
      dockParked = top;
      if (dockParkedCloseHandler) { try { top.removeEventListener('close', dockParkedCloseHandler); } catch { /* ignore */ } }
      dockParkedCloseHandler = () => {
        try { top.removeEventListener('close', dockParkedCloseHandler); } catch { /* ignore */ }
        if (dockParked === top) { dockParked = null; dock.classList.remove('is-parked'); if (dock.parentElement !== document.body) document.body.appendChild(dock); renderDock(); updateDockVisibility(); }
      };
      top.addEventListener('close', dockParkedCloseHandler);
    } else if (dockParked || dock.parentElement !== document.body) {
      dockParked = null;
      dock.classList.remove('is-parked');
      if (dock.parentElement !== document.body) document.body.appendChild(dock);
    }
  }

  function syncDockHost() {
    const dock = dockEl();
    if (!dock) return;
    if (modalOpen) {
      // 弹窗打开时悬浮条隐藏；若曾寄居在其它弹窗里，等收起时再放
      return;
    }
    if (!dockParked) {
      if (dock.parentElement !== document.body) document.body.appendChild(dock);
    }
  }

  function updateDockVisibility() {
    const dock = dockEl();
    if (!dock) return;
    const items = dockItems();
    const show = !modalOpen && items.length > 0;
    dock.hidden = !show;
    if (show) {
      // 若当前没寄居但存在其它打开的弹窗，寄居过去
      const top = openTopDialogs().pop();
      if (top) {
        if (dock.parentElement !== top) parkDockInsideOverlay();
      } else if (dockParked) {
        parkDockInsideOverlay();
      }
    }
  }

  function dockItems() {
    const items = [];
    const seen = new Set();
    for (const task of tasks.values()) {
      if (task.group) {
        if (seen.has(task.group)) continue;
        seen.add(task.group);
        const group = groups.get(task.group);
        if (!group) continue;
        const info = groupView(group);
        items.push({ type: 'group', key: group.id, title: group.title, kind: group.kind, terminal: info.terminal, updatedAt: info.lastFinishedAt, info, viewable: groupViewable(group) });
      } else {
        const info = singleView(task);
        items.push({ type: 'task', key: task.key, title: task.title, kind: task.kind, terminal: info.terminal, updatedAt: task.settled ? task.finishedAt : Date.now(), info, viewable: info.viewable });
      }
    }
    items.sort((a, b) => {
      if (a.terminal !== b.terminal) return a.terminal ? 1 : -1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return items;
  }

  function singleView(task) {
    const terminal = task.settled;
    const statusTextValue = statusText(task);
    const percent = task.percent;
    const info = terminal
      ? statusTextValue
      : (task.indeterminate || percent === null ? statusTextValue : `${task.stage || '处理中'} · ${Math.round(percent)}%`);
    return {
      terminal,
      status: task.status,
      stage: task.stage,
      percent,
      indeterminate: task.indeterminate,
      info,
      summary: terminal ? (task.status === 'done' || task.status === 'partial' ? (defaultSummary(task) || '任务已完成') : (task.error || statusTextValue)) : '',
      error: task.status === 'failed' ? (task.error || '任务失败') : '',
      viewable: hasViewResult(task),
      canCancel: !terminal && Boolean(task.cancelable) && !task.cancelRequested,
      cancelRequested: task.cancelRequested,
      retry: !terminal ? false : Boolean(task.callbacks.retry && !task.restored)
    };
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：弹窗                                                          */
  /* ------------------------------------------------------------------ */

  function ensureDialogEvents() {
    const dialog = dialogEl();
    if (!dialog || dialog.dataset.aiBound === '1') return dialog;
    dialog.dataset.aiBound = '1';
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); requestClose(); });
    dialog.addEventListener('mousedown', (event) => { dialog.dataset.maskDown = event.target === dialog ? '1' : '0'; });
    dialog.addEventListener('click', (event) => { if (event.target === dialog && dialog.dataset.maskDown !== '0') requestClose(); });
    const minBtn = dialog.querySelector('[data-ai-action="minimize"]');
    if (minBtn) minBtn.addEventListener('click', () => requestClose());
    const foot = dialog.querySelector('#ai-prog-foot');
    if (foot) {
      foot.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-ai-action]');
        if (!btn) return;
        const action = btn.getAttribute('data-ai-action');
        if (btn.disabled) return;
        if (action === 'minimize') { minimize(); return; }
        if (action === 'close') { requestClose(); return; }
        if (action === 'view') {
          const task = btn.getAttribute('data-task-key') ? tasks.get(btn.getAttribute('data-task-key')) : null;
          if (task) { performViewResult(task); return; }
          if (view?.type === 'group') {
            const group = groups.get(view.key);
            const pick = group ? pickViewResultTask(group) : null;
            if (pick) performViewResult(pick);
          }
          return;
        }
        if (action === 'cancel') {
          const key = btn.getAttribute('data-task-key');
          const task = key ? tasks.get(key) : (view?.type === 'task' ? tasks.get(view.key) : null);
          if (task) void cancelTask(task);
          return;
        }
        if (action === 'cancel-group') {
          if (view?.type === 'group') cancelGroup(view.key);
          return;
        }
        if (action === 'retry') {
          const task = btn.getAttribute('data-task-key') ? tasks.get(btn.getAttribute('data-task-key')) : (view?.type === 'task' ? tasks.get(view.key) : null);
          if (task) retryTask(task);
          return;
        }
        if (view?.type === 'task') {
          const task = tasks.get(view.key);
          const driver = task ? taskDriver(task) : null;
          if (task && driver && typeof driver.action === 'function') {
            try { driver.action(action, task, btn); } catch (error) { console.error('[PBJobTracker] 动作失败', error); }
          }
        }
      });
    }
    return dialog;
  }

  function renderAll() {
    if (!view && tasks.size > 0) {
      // 没有指定视图时不自动弹；由 dock 展示
    }
    renderModal();
    renderDock();
    updateDockVisibility();
  }

  function renderModal() {
    const dialog = ensureDialogEvents();
    if (!dialog) return;
    if (!view) {
      if (dialog.open) closeDialogQuiet();
      return;
    }
    if (!viewStillValid()) {
      view = null;
      if (dialog.open) closeDialogQuiet();
      return;
    }
    if (!modalOpen) return; // 最小化状态只更新悬浮条

    const titleEl = dialog.querySelector('#ai-prog-title');
    const kindEl = dialog.querySelector('#ai-prog-kind');
    const subEl = dialog.querySelector('#ai-prog-sub');
    const body = dialog.querySelector('#ai-prog-body');
    const foot = dialog.querySelector('#ai-prog-foot');
    const minBtn = dialog.querySelector('[data-ai-action="minimize"]');

    if (!titleEl || !body || !foot) return;

    const viewKey = `${view.type}:${view.key}`;
    const headerData = headerForView();
    if (lastHeaderViewKey !== viewKey || titleEl.textContent !== headerData.title) {
      titleEl.textContent = headerData.title;
      if (kindEl) { kindEl.textContent = headerData.kind; kindEl.hidden = !headerData.kind; }
      if (subEl) { subEl.textContent = headerData.sub; subEl.hidden = !headerData.sub; }
      dialog.setAttribute('aria-label', `${headerData.kind ? `${headerData.kind} · ` : ''}${headerData.title}`);
      lastHeaderViewKey = viewKey;
    }

    if (view.type === 'task') {
      const task = tasks.get(view.key);
      if (!task) return;
      const bodyDriver = taskDriver(task);
      body.innerHTML = bodyDriver && typeof bodyDriver.renderBody === 'function' ? bodyDriver.renderBody(task) : singleBodyHtml(task);
      body._renderKey = bodyDriver && typeof bodyDriver.bodyKey === 'function' ? String(bodyDriver.bodyKey(task)) : '';
      if (minBtn) {
        minBtn.setAttribute('aria-label', task.settled ? '关闭' : '最小化到后台运行');
        minBtn.setAttribute('title', task.settled ? '关闭' : '最小化（任务继续运行）');
      }
      const footer = singleFooter(task);
      const sig = JSON.stringify(footer.map((b) => [b.action, b.label, b.variant, b.disabled, b.taskKey || '', b.primary || false]));
      if (sig !== lastFooterSig || lastModalViewKey !== viewKey) {
        replaceFooter(foot, footerHtml(footer));
        lastFooterSig = sig;
      }
    } else {
      const group = groups.get(view.key);
      if (!group) return;
      const info = groupView(group);
      body.innerHTML = groupBodyHtml(group, info);
      if (minBtn) {
        minBtn.setAttribute('aria-label', info.terminal ? '关闭' : '最小化到后台运行');
        minBtn.setAttribute('title', info.terminal ? '关闭' : '最小化（任务继续运行）');
      }
      const footer = groupFooter(group, info);
      const sig = JSON.stringify(footer.map((b) => [b.action, b.label, b.variant, b.disabled, b.primary || false]));
      if (sig !== lastFooterSig || lastModalViewKey !== viewKey) {
        replaceFooter(foot, footerHtml(footer));
        lastFooterSig = sig;
      }
    }
    if (lastModalViewKey !== viewKey) {
      lastModalViewKey = viewKey;
      // 切换视图时焦点回到弹窗内主操作
      try {
        const primary = foot.querySelector('.ai-prog-btn--primary:not([disabled])') || foot.querySelector('[data-ai-action]');
        if (primary) primary.focus({ preventScroll: true });
      } catch { /* ignore */ }
    }
  }

  function headerForView() {
    if (view.type === 'task') {
      const task = tasks.get(view.key);
      if (!task) return { kind: '', title: '', sub: '' };
      let sub = '';
      if (task.context?.name) sub = String(task.context.name);
      else if (task.context?.bankId) sub = String(task.context.bankId);
      else if (task.context?.filename) sub = String(task.context.filename);
      return { kind: task.kind, title: task.title, sub };
    }
    const group = groups.get(view.key);
    return { kind: group?.kind || '批量任务', title: group?.title || '批量任务', sub: '' };
  }

  function singleBodyHtml(task) {
    const info = singleView(task);
    const percent = task.percent;
    const showPct = !task.indeterminate && percent !== null;
    const elapsed = formatElapsed((task.settled ? task.finishedAt : Date.now()) - task.startedAt);
    let html = '';
    html += '<div class="ai-prog-statusline">';
    html += `<span class="ai-prog-stage" data-prog-stage>${esc(task.stage || statusText(task))}</span>`;
    html += `<span class="ai-prog-pct" data-prog-pct>${showPct ? `${Math.round(percent)}%` : '处理中'}</span>`;
    html += '</div>';
    html += `<div class="ai-prog-track${task.indeterminate ? ' is-indeterminate' : ''}" data-prog-bar role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${showPct ? Math.round(percent) : 0}" aria-label="任务进度"><i style="width:${showPct ? Math.max(0, Math.min(100, percent)) : 38}%"></i></div>`;
    html += `<div class="ai-prog-meta"><span>已用时 <span class="ai-prog-mono" data-prog-elapsed>${esc(elapsed)}</span></span>`;
    if (!task.settled) html += '<span>任务在后台运行，离开页面不会中断</span>';
    else if (task.status === 'done' || task.status === 'partial') html += '<span>可关闭，或前往查看结果</span>';
    html += '</div>';
    if (task.cancelError) html += `<div class="ai-prog-note is-bad">取消失败：${esc(task.cancelError)}</div>`;
    if (!task.settled && task.pollError) html += `<div class="ai-prog-note" data-prog-pollnote>连接中断，正在重试：${esc(task.pollError)}</div>`;
    if (!task.settled && task.cancelRequested) html += '<div class="ai-prog-note">正在请求取消…</div>';
    if (task.settled) {
      if (task.status === 'failed') {
        html += `<div class="ai-prog-error" role="alert">${esc(task.error || '任务失败')}</div>`;
      } else if (task.status === 'cancelled') {
        html += '<div class="ai-prog-summary">任务已取消，未产出结果</div>';
      } else {
        const summary = defaultSummary(task);
        if (summary) html += `<div class="ai-prog-summary">${esc(summary)}</div>`;
      }
    }
    return html;
  }

  function singleFooter(task) {
    const footerDriver = taskDriver(task);
    if (footerDriver && typeof footerDriver.footer === 'function') {
      try {
        const custom = footerDriver.footer(task);
        if (Array.isArray(custom)) return custom;
      } catch (error) { console.error('[PBJobTracker] footer 失败', error); }
    }
    const info = singleView(task);
    const buttons = [];
    if (!task.settled) {
      if (info.canCancel) buttons.push({ action: 'cancel', label: '取消任务', variant: 'danger', taskKey: task.key });
      else if (task.cancelRequested) buttons.push({ action: 'cancel', label: '正在取消…', variant: 'danger', disabled: true, taskKey: task.key });
      buttons.push({ action: 'minimize', label: '后台运行', variant: 'ghost' });
      return buttons;
    }
    if (task.status === 'done' || task.status === 'partial') {
      if (info.viewable) {
        buttons.push({ action: 'close', label: '关闭', variant: 'ghost' });
        buttons.push({ action: 'view', label: '查看结果', variant: 'primary', primary: true, taskKey: task.key });
      } else {
        buttons.push({ action: 'close', label: '关闭', variant: 'primary', primary: true, taskKey: task.key });
      }
      return buttons;
    }
    if (task.status === 'failed') {
      if (info.retry) buttons.push({ action: 'retry', label: '重试', variant: 'ghost', taskKey: task.key });
      buttons.push({ action: 'close', label: '关闭', variant: info.retry ? 'ghost' : 'primary', primary: !info.retry, taskKey: task.key });
      return buttons;
    }
    buttons.push({ action: 'close', label: '关闭', variant: 'primary', primary: true, taskKey: task.key });
    return buttons;
  }

  function groupBodyHtml(group, info) {
    const elapsed = formatElapsed((info.terminal ? info.lastFinishedAt : Date.now()) - group.createdAt);
    let html = '';
    html += '<div class="ai-prog-statusline">';
    html += `<span class="ai-prog-stage">${esc(info.terminal ? (group.abortedNote || '本组任务已结束') : '批量处理中')}</span>`;
    html += `<span class="ai-prog-pct" data-prog-pct>${Math.round(info.percent)}%</span>`;
    html += '</div>';
    html += `<div class="ai-prog-track" data-prog-bar role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(info.percent)}" aria-label="批量任务进度"><i style="width:${Math.max(0, Math.min(100, info.percent))}%"></i></div>`;
    html += `<div class="ai-prog-meta"><span data-prog-count>${esc(info.countText)}</span><span>已用时 <span class="ai-prog-mono" data-prog-elapsed>${esc(elapsed)}</span></span></div>`;
    html += '<div class="ai-prog-list" id="ai-prog-list" tabindex="-1">';
    for (const task of info.list) {
      const cls = task.status === 'failed' ? 'is-failed' : task.status === 'cancelled' ? 'is-cancelled' : task.settled ? 'is-done' : 'is-active';
      const icon = task.settled
        ? (task.status === 'failed' ? '✕' : task.status === 'cancelled' ? '–' : '✓')
        : '<span class="ai-prog-spinner" aria-hidden="true"></span>';
      html += `<div class="ai-prog-row ${cls}" data-prog-row="${esc(task.key)}"${task.error ? ` title="${esc(task.error)}"` : ''}>`;
      html += `<span class="ai-prog-row-icon" aria-hidden="true">${icon}</span>`;
      html += `<span class="ai-prog-row-title">${esc(task.title)}</span>`;
      html += `<span class="ai-prog-row-info" data-row-info>${esc(rowInfoText(task))}</span>`;
      html += '</div>';
    }
    if (info.remaining > 0) {
      const text = info.terminal
        ? `其余 ${info.remaining} 题未执行${group.cancelRequested ? '（已取消）' : ''}`
        : `其余 ${info.remaining} 题排队中`;
      html += `<div class="ai-prog-row is-pending"><span class="ai-prog-row-icon" aria-hidden="true">·</span><span class="ai-prog-row-title">${esc(text)}</span><span class="ai-prog-row-info"></span></div>`;
    }
    html += '</div>';
    if (group.restoredPartial && info.terminal) {
      html += '<div class="ai-prog-note">页面刷新后仅恢复了已提交的子任务，未提交的题目需回到原页面重新发起</div>';
    }
    if (group.abortedNote) html += `<div class="ai-prog-note is-bad">${esc(group.abortedNote)}</div>`;
    return html;
  }

  function groupFooter(group, info) {
    const buttons = [];
    if (!info.terminal) {
      if (info.canCancelAny) buttons.push({ action: 'cancel-group', label: '取消全部', variant: 'danger' });
      else if (group.cancelRequested) buttons.push({ action: 'cancel-group', label: '正在取消…', variant: 'danger', disabled: true });
      buttons.push({ action: 'minimize', label: '后台运行', variant: 'ghost' });
      return buttons;
    }
    if (groupViewable(group)) {
      buttons.push({ action: 'close', label: '关闭', variant: 'ghost' });
      buttons.push({ action: 'view', label: '查看结果', variant: 'primary', primary: true });
    } else {
      buttons.push({ action: 'close', label: '关闭', variant: 'primary', primary: true });
    }
    return buttons;
  }

  function replaceFooter(foot, html) {
    const active = document.activeElement;
    const focusAction = active && foot.contains(active) ? active.getAttribute('data-ai-action') : '';
    foot.innerHTML = html;
    if (focusAction) {
      const again = foot.querySelector(`[data-ai-action="${focusAction}"]`);
      if (again && !again.disabled) { try { again.focus({ preventScroll: true }); } catch { /* ignore */ } }
    }
  }

  function footerSignature(buttons) {
    return JSON.stringify(buttons.map((b) => [b.action, b.label, b.variant, b.disabled, b.taskKey || '', b.primary || false]));
  }

  function syncFooterButtons(buttons) {
    const dialog = dialogEl();
    if (!dialog) return;
    const foot = dialog.querySelector('#ai-prog-foot');
    if (!foot) return;
    const sig = footerSignature(buttons);
    if (sig === lastFooterSig) return;
    replaceFooter(foot, footerHtml(buttons));
    lastFooterSig = sig;
  }

  function footerHtml(buttons) {
    return buttons.map((btn) => {
      const cls = `ai-prog-btn ai-prog-btn--${btn.variant || 'ghost'}${btn.primary ? ' is-primary' : ''}`;
      const attrs = [`type="button"`, `class="${cls}"`, `data-ai-action="${esc(btn.action)}"`];
      if (btn.taskKey) attrs.push(`data-task-key="${esc(btn.taskKey)}"`);
      if (btn.disabled) attrs.push('disabled aria-disabled="true"');
      return `<button ${attrs.join(' ')}>${esc(btn.label)}</button>`;
    }).join('');
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：右下角悬浮条                                                  */
  /* ------------------------------------------------------------------ */

  let lastDockSig = '';

  function renderDock() {
    const dock = dockEl();
    if (!dock) return;
    const list = dock.querySelector('#ai-prog-dock-list');
    if (!list) return;
    const items = dockItems();
    const sig = items.map((item) => `${item.type}:${item.key}:${item.terminal ? 1 : 0}:${item.viewable ? 1 : 0}:${item.title}:${item.kind}`).join('|');
    if (sig === lastDockSig) { updateDockLiveDom(list, items); return; }
    lastDockSig = sig;
    list.innerHTML = items.map((item) => {
      const info = item.info;
      const cls = item.terminal ? (info.status === 'failed' ? 'is-failed' : info.status === 'cancelled' ? 'is-cancelled' : 'is-done') : 'is-active';
      const icon = item.terminal
        ? (info.status === 'failed' ? '✕' : info.status === 'cancelled' ? '–' : '✓')
        : '<span class="ai-prog-spinner" aria-hidden="true"></span>';
      const pctText = item.terminal ? (item.type === 'group' ? info.countText : (item.viewable ? '查看结果' : info.info)) : (item.type === 'group' ? info.countText : (info.indeterminate || info.percent === null ? info.stage || '处理中' : `${Math.round(info.percent)}%`));
      const barWidth = item.type === 'group' ? info.percent : (info.percent === null ? 38 : info.percent);
      const indet = item.type === 'task' && !item.terminal && (info.indeterminate || info.percent === null);
      return `<button type="button" class="ai-prog-dock-item ${cls}" data-dock-type="${item.type}" data-dock-key="${esc(item.key)}" aria-label="${esc(item.title)} · ${esc(pctText)}">
        <span class="ai-prog-dock-icon" aria-hidden="true">${icon}</span>
        <span class="ai-prog-dock-main">
          <span class="ai-prog-dock-title">${esc(item.title)}</span>
          <span class="ai-prog-dock-bar${indet ? ' is-indeterminate' : ''}" data-dock-bar><i style="width:${Math.max(0, Math.min(100, barWidth))}%"></i></span>
        </span>
        <span class="ai-prog-dock-info" data-dock-info>${esc(pctText)}</span>
      </button>`;
    }).join('');
    // 事件委托只绑定一次
    if (list.dataset.aiBound !== '1') {
      list.dataset.aiBound = '1';
      list.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-dock-key]');
        if (!btn) return;
        const type = btn.getAttribute('data-dock-type');
        const key = btn.getAttribute('data-dock-key');
        if (type === 'group' && groups.has(key)) openView({ type: 'group', key });
        else if (type === 'task' && tasks.has(key)) openView({ type: 'task', key });
      });
    }
  }

  function updateDockLiveDom(list, items) {
    for (const item of items) {
      const el = list.querySelector(`[data-dock-key="${cssEscape(item.key)}"]`);
      if (!el) continue;
      const infoEl = el.querySelector('[data-dock-info]');
      const bar = el.querySelector('[data-dock-bar] i');
      const info = item.info;
      if (item.terminal) continue;
      const text = item.type === 'group' ? info.countText : (info.indeterminate || info.percent === null ? (info.stage || '处理中') : `${Math.round(info.percent)}%`);
      if (infoEl) infoEl.textContent = text;
      if (bar) bar.style.width = `${Math.max(0, Math.min(100, item.type === 'group' ? info.percent : (info.percent ?? 38)))}%`;
    }
  }

  function updateDockLive() {
    const dock = dockEl();
    if (!dock || dock.hidden) return;
    const list = dock.querySelector('#ai-prog-dock-list');
    if (!list) return;
    updateDockLiveDom(list, dockItems());
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, '\\$&');
  }

  /* ------------------------------------------------------------------ */
  /* 轮询                                                                */
  /* ------------------------------------------------------------------ */

  function activeTasks() {
    return [...tasks.values()].filter((task) => !task.settled);
  }

  async function pollTask(task) {
    if (task.settled || task.polling) return;
    if (task.status === 'pending' && !task.id && !task.pollFn && !taskDriver(task)?.poll) return;
    task.polling = true;
    try {
      let job = null;
      if (task.pollFn) {
        job = await task.pollFn(task);
      } else if (taskDriver(task)?.poll) {
        job = await taskDriver(task).poll(task);
      } else {
        const res = await fetchJson(`${API_V2}/jobs/${encodeURIComponent(task.id)}`);
        if (res.status === 404 || res.code === 'not-found') {
          if (task.restored) {
            tasks.delete(task.key);
            if (view && view.type === 'task' && view.key === task.key) view = null;
            recomputeGroups();
            persist();
            renderAll();
            return;
          }
          applyJob(task, { id: task.id, status: 'failed', error: '任务不存在（可能已被清理）' });
          return;
        }
        if (res.ok !== true) throw new Error(res.error || res.message || '读取任务失败');
        job = res.job || null;
        if (!job) throw new Error('任务返回为空');
      }
      if (!job) throw new Error('任务无响应');
      task.failures = 0;
      task.pollError = '';
      applyJob(task, job);
    } catch (error) {
      if (task.settled) return;
      task.failures = (task.failures || 0) + 1;
      const wait = task.failures >= 3 ? 5000 : task.failures === 2 ? 3000 : 2000;
      task.nextPollAt = Date.now() + wait;
      task.pollError = String(error?.message ?? error);
      if (!modalOpen) updateDockLive();
      else { const note = document.querySelector('#ai-progress-modal [data-prog-pollnote]'); if (note) note.textContent = `连接中断，正在重试：${task.pollError}`; }
    } finally {
      task.polling = false;
    }
  }

  function pollNow() {
    if (document.hidden) return;
    const now = Date.now();
    for (const task of activeTasks()) {
      if (task.polling) continue;
      if (task.status === 'pending' && !task.id && !task.pollFn && !taskDriver(task)?.poll) continue;
      if (task.nextPollAt > now) continue;
      void pollTask(task);
    }
  }

  function schedulePollSoon() {
    for (const task of activeTasks()) task.nextPollAt = Date.now();
    window.setTimeout(pollNow, 0);
  }

  function tick() {
    pollNow();
    if (modalOpen && view) updateLive();
  }

  function startTicker() {
    if (tickTimer) return;
    tickTimer = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      for (const task of activeTasks()) task.nextPollAt = 0;
      pollNow();
      if (modalOpen && view) updateLive();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 持久化与恢复                                                        */
  /* ------------------------------------------------------------------ */

  function persist() {
    const list = [];
    for (const task of tasks.values()) {
      if (!task.persist) continue;
      const driver = taskDriver(task);
      const keepWithoutId = Boolean(driver?.persistWithoutId);
      if (!task.id && !keepWithoutId) continue;
      list.push({
        key: task.key,
        id: task.id,
        title: task.title,
        kind: task.kind,
        source: task.source,
        context: task.context,
        group: task.group,
        groupTitle: task.groupTitle,
        groupTotal: task.group ? (groups.get(task.group)?.total || task.groupTotal || 0) : 0,
        groupKind: task.groupKind || (task.group ? groups.get(task.group)?.kind || '' : ''),
        status: task.status,
        stage: task.stage,
        percent: task.percent,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt || 0
      });
    }
    try {
      if (list.length === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch { /* localStorage 不可用时忽略 */ }
  }

  function makeRestoredTask(pointer, job, { terminal = false } = {}) {
    const status = normalizeStatus(job?.status ?? pointer.status ?? 'running');
    const percent = jobPercent(job) ?? (Number.isFinite(Number(pointer.percent)) ? Number(pointer.percent) : null);
    const task = {
      key: String(pointer.key || `${pointer.source}-${Date.now().toString(36)}-${(seq += 1)}`),
      id: String(pointer.id || job?.id || ''),
      title: String(pointer.title || job?.title || '任务'),
      kind: String(pointer.kind || '任务'),
      source: String(pointer.source),
      context: cloneJson(pointer.context || {}),
      group: String(pointer.group || ''),
      groupTitle: String(pointer.groupTitle || ''),
      groupTotal: Number(pointer.groupTotal) || 0,
      groupKind: String(pointer.groupKind || ''),
      status,
      stage: jobStage(job) || String(pointer.stage || ''),
      percent: terminal && (status === 'done' || status === 'partial') ? 100 : percent,
      indeterminate: !terminal && percent === null,
      error: job?.error ? String(job.error) : null,
      job: job || null,
      createdAt: parseTime(job?.createdAt) || Number(pointer.startedAt) || Date.now(),
      startedAt: Number(pointer.startedAt) || parseTime(job?.createdAt) || Date.now(),
      finishedAt: terminal ? (parseTime(job?.finishedAt) || parseTime(job?.updatedAt) || Number(pointer.finishedAt) || Date.now()) : 0,
      cancelable: !terminal && Boolean(job?.capabilities?.cancel),
      cancelRequested: false,
      cancelError: '',
      persist: true,
      restored: true,
      settled: terminal,
      dismissOnSettle: false,
      autoClose: undefined,
      failures: 0,
      nextPollAt: 0,
      polling: false,
      pollError: '',
      callbacks: { onProgress: null, onDone: null, onFail: null, onCancelled: null, onSettled: null, viewResult: null, retry: null },
      pollFn: null,
      cancelFn: null,
      summaryFn: null,
      waiters: []
    };
    if (task.source === 'intake' && job?.batchId) task.context = { ...task.context, batchId: job.batchId };
    // 去重 key
    while (tasks.has(task.key)) task.key = `${task.key}-r${(seq += 1)}`;
    tasks.set(task.key, task);
    if (task.group) ensureGroup(task, { groupTitle: pointer.groupTitle, groupTotal: pointer.groupTotal, groupKind: pointer.groupKind });
    return task;
  }

  async function restoreAll() {
    if (restoreStarted) return;
    restoreStarted = true;
    let pointers = [];
    try { pointers = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); } catch { pointers = []; }
    if (!Array.isArray(pointers) || pointers.length === 0) return;
    const now = Date.now();
    // 读取当前已存在的任务（避免与本次会话新建任务重复）
    for (const p of pointers) {
      if (!p || typeof p !== 'object' || !p.source) continue;
      if (p.key && tasks.has(p.key)) continue;
      const driver = drivers.get(p.source) || null;
      let job = null;
      let networkDown = false;
      try {
        if (typeof driver?.restore === 'function') {
          job = await driver.restore(p);
        } else if (p.id) {
          const res = await fetchJson(`${API_V2}/jobs/${encodeURIComponent(p.id)}`);
          if (res.status === 404 || res.code === 'not-found') { job = null; }
          else if (res.ok === true && res.job) { job = res.job; }
          else if (res.code === 'network') networkDown = true;
        }
      } catch { networkDown = true; }

      if (networkDown) {
        // 服务暂时不可达：活跃任务按原样恢复，由轮询继续重试；已结束任务直接丢弃
        if (isTerminalStatus(normalizeStatus(p.status))) continue;
        const task = makeRestoredTask(p, { id: p.id, status: p.status, stage: p.stage, progress: { percent: p.percent, stage: p.stage } }, { terminal: false });
        try { driver?.restoreSync?.(task); } catch { /* ignore */ }
        continue;
      }
      if (!job) continue;
      const status = normalizeStatus(job.status);
      if (isTerminalStatus(status)) {
        const finishedAt = parseTime(job.finishedAt) || parseTime(job.updatedAt) || Number(p.finishedAt) || 0;
        if (finishedAt > 0 && now - finishedAt > KEEP_TERMINAL_MS) continue;
        const task = makeRestoredTask(p, job, { terminal: true });
        try { driver?.restoreSync?.(task); } catch { /* ignore */ }
      } else {
        const task = makeRestoredTask(p, job, { terminal: false });
        task.nextPollAt = 0;
        try { driver?.restoreSync?.(task); } catch { /* ignore */ }
      }
    }
    // 标记恢复不完整的批量分组（尚有未提交的子任务）
    for (const group of groups.values()) {
      const list = tasksOfGroup(group.id);
      if (list.length === 0) continue;
      if (list.length < group.total) group.restoredPartial = true;
      if (group.restoredPartial && list.every((task) => task.settled)) group.closed = true;
    }
    recomputeGroups();
    persist();
    renderAll();

    const active = [...tasks.values()].filter((task) => !task.settled);
    if (active.length > 0) {
      active.sort((a, b) => a.startedAt - b.startedAt);
      const first = active[0];
      openView(first.group ? { type: 'group', key: first.group } : { type: 'task', key: first.key });
    } else {
      const recent = [...tasks.values()].filter((task) => task.settled && now - task.finishedAt <= KEEP_TERMINAL_MS);
      if (recent.length > 0) {
        recent.sort((a, b) => b.finishedAt - a.finishedAt);
        const latest = recent[0];
        openView(latest.group ? { type: 'group', key: latest.group } : { type: 'task', key: latest.key });
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 对外接口                                                            */
  /* ------------------------------------------------------------------ */

  function registerSource(source, driver = {}) {
    if (!source) return;
    drivers.set(String(source), driver || {});
  }

  function findActive(source, predicate = null) {
    for (const task of tasks.values()) {
      if (task.settled) continue;
      if (source && task.source !== source) continue;
      if (predicate && !predicate(task)) continue;
      return task;
    }
    return null;
  }

  function findByJobId(id) {
    const target = String(id ?? '');
    if (!target) return null;
    for (const task of tasks.values()) if (task.id === target) return task;
    return null;
  }

  function dismissWhere(predicate) {
    for (const task of [...tasks.values()]) {
      if (task.settled && predicate(task)) dismissTask(task, { silent: true });
    }
    persist();
    renderAll();
  }

  function cancelAndDismiss(task) {
    if (!task) return;
    if (!task.settled) {
      task.dismissOnSettle = true;
      void cancelTask(task);
    } else {
      dismissTask(task, { silent: true });
    }
    closeDialogQuiet();
    persist();
    renderAll();
  }

  function openTaskKey(key) {
    const task = tasks.get(key);
    if (!task) return false;
    openView(task.group ? { type: 'group', key: task.group } : { type: 'task', key: task.key });
    return true;
  }

  function openGroupKey(groupId) {
    if (!groups.has(groupId)) return false;
    openView({ type: 'group', key: groupId });
    return true;
  }

  const api = {
    begin,
    track,
    registerSource,
    findActive,
    findByJobId,
    dismissWhere,
    dismissTask,
    dismissGroup,
    cancelTask,
    cancelAndDismiss,
    cancelGroup,
    finishGroup,
    groupCanceled,
    openTaskKey,
    openGroupKey,
    minimize,
    requestClose,
    statusText,
    get tasks() { return [...tasks.values()]; },
    get activeCount() { return activeTasks().length; },
    /** 允许宿主把 showToast 桥接进来（可选） */
    setToast(fn) { if (typeof fn === 'function') toastBridge = fn; },
    /** 供自测/调试用 */
    _debug: { tasks, groups, drivers, dockItems, groupView, singleView }
  };

  window.PBJobTracker = api;

  // 启动：绑定弹窗事件，准备恢复
  function boot() {
    ensureDialogEvents();
    startTicker();
    const schedule = () => { window.setTimeout(() => { void restoreAll(); }, 0); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, { once: true });
    else schedule();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
