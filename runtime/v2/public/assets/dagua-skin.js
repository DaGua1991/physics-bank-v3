/* ============================================================
   DaGua 物理题库 v3 · 三校色 + 亮暗主题（皮肤层脚本）
   ------------------------------------------------------------
   只操作 data-skin / data-accent / 场景归一与新增控件 DOM。
   不触碰底层路由、题库数据；场景归一靠监听属性变化实现，
   因为底层的 applyScene 是闭包内函数，外部拿不到。
   ============================================================ */
(function () {
  'use strict';
  var root = document.documentElement;
  var ACCENT_KEY = 'physics-bank-v3.accent';
  var SCENE_KEY = 'physics-bank-v2.scene'; // v2 自己的偏好键，用来归一把

  root.dataset.skin = 'dagua';

  /* ---------- 主色切换 ---------- */
  function applyAccent(name, persist) {
    var next = ['purple', 'red', 'blue'].indexOf(name) >= 0 ? name : 'purple';
    root.dataset.accent = next;
    document.querySelectorAll('[data-accent-set]').forEach(function (b) {
      var on = b.dataset.accentSet === next;
      b.classList.toggle('is-active', on);
      if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(on));
    });
    if (persist) {
      try { localStorage.setItem(ACCENT_KEY, next); } catch (e) { /* 隐私模式忽略 */ }
    }
  }

  var stored = 'purple';
  try { stored = localStorage.getItem(ACCENT_KEY) || 'purple'; } catch (e) { /* ignore */ }
  applyAccent(stored, false);

  document.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-accent-set]');
    if (btn) applyAccent(btn.dataset.accentSet, true);
  });

  /* ---------- 场景归一：只保留亮 / 暗 ---------- */
  // 场景 → 亮暗映射（ocean 属亮，rain/fire/forest 属暗）
  var SCENE_TONE = { ocean: 'light', rain: 'dark', fire: 'dark', forest: 'dark', light: 'light', dark: 'dark' };
  var guarding = false;

  function normalizeScene() {
    if (guarding) return;
    var scene = root.dataset.scene;
    if (scene === 'light' || scene === 'dark') return; // 已是目标主题
    var tone = SCENE_TONE[scene] || 'light';
    guarding = true;
    try {
      root.dataset.scene = tone;        // 'light' 或 'dark'
      root.dataset.tone = tone;
      root.dataset.theme = tone;
      root.dataset.surface = 'static';  // 静态底，不渲染场景
      var name = document.getElementById('scene-name');
      if (name) name.textContent = tone === 'dark' ? '暗色' : '亮色';
      document.querySelectorAll('[data-scene-set]').forEach(function (b) {
        var on = b.dataset.sceneSet === tone;
        b.classList.toggle('is-active', on);
        if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(on));
      });
      // 把偏好也改掉，避免下次刷新又从旧场景恢复
      try { localStorage.setItem(SCENE_KEY, tone); } catch (e) { /* ignore */ }
    } finally {
      guarding = false;
    }
  }

  // 立即归一一次（脚本在 app.js 之后，此时初始 applyScene 已跑过）
  normalizeScene();
  // 底层的 initScene 有异步 prefs 恢复，可能之后又设回旧场景 —— 监听拦截
  if (window.MutationObserver) {
    var obs = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        if (records[i].type === 'attributes' && records[i].attributeName === 'data-scene') {
          normalizeScene();
          break;
        }
      }
    });
    obs.observe(root, { attributes: true, attributeFilter: ['data-scene'] });
  }

  /* ---------- 注入顶部主色切换圆点 ---------- */
  function injectBar() {
    if (document.querySelector('.dagua-accent-bar')) return;
    var sceneSwitch = document.querySelector('.scene-switch');
    if (!sceneSwitch) return;
    var bar = document.createElement('div');
    bar.className = 'dagua-accent-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '界面主色');
    bar.innerHTML =
      '<span class="dagua-accent-bar__label">主色</span>' +
      '<button type="button" class="dagua-dot dagua-dot--purple" data-accent-set="purple" aria-label="清华紫 · 结构" title="清华紫 · 结构"></button>' +
      '<button type="button" class="dagua-dot dagua-dot--red" data-accent-set="red" aria-label="北大红 · 答案" title="北大红 · 答案"></button>' +
      '<button type="button" class="dagua-dot dagua-dot--blue" data-accent-set="blue" aria-label="二中蓝 · 内容" title="二中蓝 · 内容"></button>';
    sceneSwitch.parentNode.insertBefore(bar, sceneSwitch.nextSibling);
    applyAccent(root.dataset.accent || 'purple', false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectBar);
  } else {
    injectBar();
  }
})();
