/* 工具箱公共 UI 小件：工具标题、状态、进度、任务入口。 */
(() => {
  'use strict';
  function node(target) {
    return typeof target === 'string' ? document.querySelector(target) : target;
  }
  function status(target, text, state = '') {
    const el = node(target);
    if (!el) return;
    el.textContent = text;
    el.dataset.state = state;
  }
  function progress(target, percent, stage = '') {
    const el = node(target);
    if (!el) return;
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    el.style.setProperty('--progress', `${value}%`);
    el.dataset.progress = String(value);
    if (stage !== '') el.dataset.stage = stage;
  }
  function taskLink(target, job, prefix = '/physics-bank-v2/toolbox/jobs') {
    const el = node(target);
    if (!el) return;
    el.replaceChildren();
    if (!job?.id) return;
    const link = document.createElement('a');
    link.href = '#';
    link.textContent = `任务 ${job.id}`;
    link.addEventListener('click', (event) => { event.preventDefault(); window.dispatchEvent(new CustomEvent('dsh:job-open', { detail: { id: job.id } })); });
    el.appendChild(link);
  }
  window.ToolUI = { status, progress, taskLink, prefix: '/physics-bank-v2/toolbox/jobs' };
})();
