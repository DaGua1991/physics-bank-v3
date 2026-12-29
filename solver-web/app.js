/*
 * DaGua 物理题求解器 · P0 主逻辑
 * 纯前端：配置存 localStorage，原图与历史存 IndexedDB，模型直连 DeepSeek OpenAI 兼容接口。
 */
(function () {
  'use strict';

  // ---------- 基础工具 ----------
  var $ = function (s, root) { return (root || document).querySelector(s); };
  var $$ = function (s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function toast(title, desc, isErr) {
    var el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.innerHTML = '<b></b><span></span>';
    $('b', el).textContent = title;
    $('span', el).textContent = desc || '';
    $('#toast-stack').appendChild(el);
    setTimeout(function () { el.remove(); }, 4500);
  }

  // ---------- 配置（localStorage） ----------
  var CFG_KEY = 'dagua-solver-config-v1';
  // 管理员密码与服务端默认密钥由本机私有文件 config.local.js 注入（该文件不入版本库）。
  // 缺失时相应模式自动禁用，不影响自填 API Key 的正常使用。
  var LOCAL_CFG = (typeof window !== 'undefined' && window.DAGUA_SOLVER_LOCAL) || {};
  var ADMIN_PASSWORD = LOCAL_CFG.adminPassword || '';
  var SERVER_DEFAULT_API_KEY = LOCAL_CFG.defaultApiKey || '';
  var DEFAULT_CFG = {
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    model: 'deepseek-flash',
    tone: 'light',
    accent: 'purple',
    useDefaultKey: false
  };
  var cfg = loadCfg();

  // 出厂状态始终用用户自己填的密钥；只有勾选并验证管理员密码后才切到内置密钥
  function effectiveApiKey() {
    return cfg.useDefaultKey ? SERVER_DEFAULT_API_KEY : (cfg.apiKey || '');
  }

  function loadCfg() {
    try {
      var raw = localStorage.getItem(CFG_KEY);
      if (!raw) return Object.assign({}, DEFAULT_CFG);
      var loaded = JSON.parse(raw);
      // 旧默认模型（推理型，易耗尽输出额度）自动迁移到 flash
      if (loaded.model === 'deepseek-v4-flash-vision-exp') loaded.model = 'deepseek-flash';
      if (typeof loaded.useDefaultKey !== 'boolean') loaded.useDefaultKey = false;
      return Object.assign({}, DEFAULT_CFG, loaded);
    } catch (e) { return Object.assign({}, DEFAULT_CFG); }
  }
  function saveCfg(next) {
    cfg = Object.assign({}, cfg, next);
    try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) { /* 隐私模式忽略 */ }
    updateModelChip();
    applyTheme();
  }
  function applyTheme() {
    var tone = cfg.tone || 'light', accent = cfg.accent || 'purple';
    document.documentElement.dataset.tone = tone;
    document.documentElement.dataset.accent = accent;
    var tb = $('#tone-btn');
    if (tb) tb.textContent = tone === 'dark' ? '亮色' : '暗色';
    $$('[data-accent-set]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.accentSet === accent));
    });
  }
  function updateModelChip() {
    var chip = $('#model-chip');
    chip.textContent = '模型：' + (cfg.model || '未设置');
    chip.title = (cfg.baseUrl || '') + ' · ' + (cfg.model || '');
  }

  // ---------- 历史（IndexedDB） ----------
  var DB_NAME = 'dagua-solver-db';
  var STORE = 'history';
  var db = null;

  function openDB() {
    return new Promise(function (resolve, reject) {
      if (db) return resolve(db);
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var database = req.result;
        if (!database.objectStoreNames.contains(STORE)) {
          var store = database.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt');
        }
      };
      req.onsuccess = function () { db = req.result; resolve(db); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function dbPut(record) {
    return openDB().then(function (database) {
      return new Promise(function (resolve, reject) {
        var tx = database.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(record);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function dbAll() {
    return openDB().then(function (database) {
      return new Promise(function (resolve, reject) {
        var req = database.transaction(STORE, 'readonly').objectStore(STORE).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function dbDelete(id) {
    return openDB().then(function (database) {
      return new Promise(function (resolve, reject) {
        var tx = database.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(id);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  // ---------- 状态 ----------
  var state = {
    figures: [],      // { id, name, dataUrl, w, h, mime }
    activeFig: 0,
    boxes: [],        // { figId, x, y, w, h, widthCm }  相对坐标 0..1
    draft: null,      // 当前求解结果
    currentId: null,
    cropCache: {}     // 按 box 缓存裁剪后的 dataURL
  };

  // ---------- 求解用时 / 预估 ----------
  // 预估取本机最近 5 次成功求解的中位数；沿用 v3 的 mm:ss 格式。
  var SOLVE_TIME_KEY = 'dagua-solver-times-v1';
  function solveTimes() {
    try {
      var v = JSON.parse(localStorage.getItem(SOLVE_TIME_KEY) || '[]');
      return Array.isArray(v) ? v.filter(function (n) {
        return typeof n === 'number' && isFinite(n) && n > 0;
      }).slice(-5) : [];
    } catch (e) { return []; }
  }
  function recordSolveTime(ms) {
    if (!(ms > 0)) return;
    var a = solveTimes();
    a.push(Math.round(ms));
    try { localStorage.setItem(SOLVE_TIME_KEY, JSON.stringify(a.slice(-5))); } catch (e) {}
  }
  function estimateSolveMs() {
    var a = solveTimes().slice().sort(function (x, y) { return x - y; });
    return a.length ? a[Math.floor(a.length / 2)] : 0;
  }
  function fmtDuration(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var mm = String(Math.floor(s / 60)).padStart(2, '0');
    var ss = String(s % 60).padStart(2, '0');
    return mm + ':' + ss;
  }
  var solveTimer = null;
  var solveStart = 0;
  var solveEstimate = 0;
  function tickSolveTimer() {
    var el = $('#progress-time');
    if (!el || !solveStart) return;
    el.textContent = '已用 ' + fmtDuration(Date.now() - solveStart) +
      ' · 预计 ' + (solveEstimate ? fmtDuration(solveEstimate) : '—');
  }
  function stopSolveTimer() {
    if (solveTimer) { clearInterval(solveTimer); solveTimer = null; }
  }
  function startSolveTimer() {
    stopSolveTimer();
    solveStart = Date.now();
    solveEstimate = estimateSolveMs();
    tickSolveTimer();
    solveTimer = setInterval(tickSolveTimer, 1000);
  }

  // ---------- 图片输入 ----------
  var ALLOWED_MIME = { 'image/png': 1, 'image/jpeg': 1, 'image/webp': 1 };
  var MAX_FIGS = 6;

  // 压缩到最长边 1800、统一 JPEG：避免多张高清图 base64 把请求体撑爆
  function loadImageFile(file) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onerror = function () { resolve(null); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { resolve(null); };
        img.onload = function () {
          var scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
          var w = Math.max(1, Math.round(img.naturalWidth * scale));
          var h = Math.max(1, Math.round(img.naturalHeight * scale));
          var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          var cx = cv.getContext('2d');
          cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, w, h);
          cx.drawImage(img, 0, 0, w, h);
          var url;
          try { url = cv.toDataURL('image/jpeg', 0.86); } catch (e) { url = String(reader.result); }
          resolve({
            id: 'fig-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            name: file.name || ('图片' + (state.figures.length + 1)),
            dataUrl: url, w: w, h: h,
            origW: img.naturalWidth, origH: img.naturalHeight,
            mime: 'image/jpeg', _img: img
          });
        };
        img.src = String(reader.result);
      };
      try { reader.readAsDataURL(file); } catch (e) { resolve(null); }
    });
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    var images = files.filter(function (f) { return ALLOWED_MIME[f.type]; });
    var rejected = files.length - images.length;
    if (rejected > 0) toast('已忽略 ' + rejected + ' 个文件', '仅支持 PNG / JPG / WEBP', true);
    var room = MAX_FIGS - state.figures.length;
    if (room <= 0 && images.length) { toast('图片已达上限', '最多 ' + MAX_FIGS + ' 张，请先移除', true); return; }
    if (images.length > room) {
      toast('只取前 ' + room + ' 张', '一次最多 ' + MAX_FIGS + ' 张图片', true);
      images = images.slice(0, room);
    }
    if (!images.length) return;
    Promise.all(images.map(loadImageFile)).then(function (added) {
      added = added.filter(Boolean);
      if (!added.length) { toast('图片读取失败', '请换一张图片重试', true); return; }
      state.figures = state.figures.concat(added);
      renderFigList(); renderCanvas();
      $('#solve').disabled = false;
      toast('已导入 ' + added.length + ' 张图片', '已自动压缩，可继续拖入或粘贴');
    }).catch(function (err) { toast('图片导入失败', err.message || String(err), true); });
  }

  function renderFigList() {
    var list = $('#fig-list');
    var tabs = $('#fig-tabs');
    if (state.figures.length === 0) { list.innerHTML = ''; if (tabs) tabs.innerHTML = ''; return; }
    if (tabs) {
      tabs.innerHTML = state.figures.map(function (f, i) {
        return '<button class="seg-btn' + (i === state.activeFig ? ' is-active' : '') +
          '" data-figtab="' + i + '" role="tab" aria-selected="' + (i === state.activeFig) + '">图' + (i + 1) + '</button>';
      }).join('');
    }
    list.innerHTML = state.figures.map(function (f, i) {
      return '<div class="fig-item' + (i === state.activeFig ? ' is-active' : '') + '" data-idx="' + i + '">' +
        '<img class="fig-item__thumb" src="' + f.dataUrl + '" alt="">' +
        '<div class="fig-item__meta"><b>' + escapeHtml(f.name) + '</b><span>' + f.w + '×' + f.h + ' px</span></div>' +
        '<button class="fig-item__del" data-del="' + i + '" title="移除" aria-label="移除">×</button></div>';
    }).join('');
  }

  // ---------- 框选 canvas ----------
  var drag = null;
  function renderCanvas() {
    var canvas = $('#fig-canvas');
    var empty = $('#canvas-empty');
    var fig = state.figures[state.activeFig];
    if (!fig) { canvas.style.display = 'none'; empty.style.display = ''; return; }
    empty.style.display = 'none';
    canvas.style.display = 'block';

    var img = new Image();
    img.onload = function () {
      var maxW = Math.max(240, (canvas.parentElement.clientWidth || 680) - 20);
      var scale = Math.min(1, maxW / img.naturalWidth, 420 / img.naturalHeight);
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      var ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      // 画已有框
      state.boxes.filter(function (b) { return b.figId === fig.id; }).forEach(function (b) {
        ctx.strokeStyle = '#1D50A2'; ctx.lineWidth = 2;
        ctx.strokeRect(b.x * canvas.width, b.y * canvas.height, b.w * canvas.width, b.h * canvas.height);
      });
      if (drag) {
        ctx.strokeStyle = '#660874'; ctx.lineWidth = 2; ctx.setLineDash([5, 3]);
        ctx.strokeRect(drag.x * canvas.width, drag.y * canvas.height, drag.w * canvas.width, drag.h * canvas.height);
        ctx.setLineDash([]);
      }
    };
    img.src = fig.dataUrl;
  }

  function canvasPos(e) {
    var rect = $('#fig-canvas').getBoundingClientRect();
    var cx = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    var cy = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
    return { x: Math.max(0, Math.min(1, cx / rect.width)), y: Math.max(0, Math.min(1, cy / rect.height)) };
  }

  function bindCanvas() {
    var canvas = $('#fig-canvas');
    canvas.addEventListener('pointerdown', function (e) {
      if (!state.figures[state.activeFig]) return;
      var p = canvasPos(e); drag = { x0: p.x, y0: p.y, x: p.x, y: p.y, w: 0, h: 0 };
      canvas.setPointerCapture(e.pointerId);
      renderCanvas();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var p = canvasPos(e);
      drag.x = Math.min(drag.x0, p.x); drag.y = Math.min(drag.y0, p.y);
      drag.w = Math.abs(p.x - drag.x0); drag.h = Math.abs(p.y - drag.y0);
      $('#box-coord').textContent = [drag.x, drag.y, drag.w, drag.h].map(function (n) { return n.toFixed(3); }).join(', ');
      renderCanvas();
    });
    canvas.addEventListener('pointerup', function () {
      $('#box-add').disabled = !drag || drag.w < 0.01 || drag.h < 0.01;
      $('#box-clear').disabled = !drag;
    });
  }

  // ---------- 渲染：v3 原版（逐行照搬 assets/app.js；仅 figureUrl 改为读本地裁剪图） ----------
  function figuresOfItem(item) {
    if (Array.isArray(item.assets) && item.assets.length > 0) {
      return item.assets.filter(function (entry) { return entry && typeof entry.file === 'string' && entry.file !== ''; });
    }
    return (Array.isArray(item.figs) ? item.figs : [])
      .filter(function (file) { return typeof file === 'string' && file !== ''; })
      .map(function (file) { return { file: file, widthCm: null }; });
  }

  function figureUrl(item, entry) { return entry.file; }

  // 按相对坐标从原图裁出题图，生成 dataURL，供 v3 的 renderFigure 原样使用
  function cropFigure(box) {
    var key = [box.figId, box.x, box.y, box.w, box.h].join('|');
    if (Object.prototype.hasOwnProperty.call(state.cropCache, key)) return state.cropCache[key];
    var fig = state.figures.filter(function (f) { return f.id === box.figId; })[0];
    if (!fig || !fig._img) return null;
    var iw = fig._img.naturalWidth, ih = fig._img.naturalHeight;
    var sx = Math.max(0, Math.round((Number(box.x) || 0) * iw));
    var sy = Math.max(0, Math.round((Number(box.y) || 0) * ih));
    var sw = Math.max(1, Math.round((Number(box.w) || 0) * iw));
    var sh = Math.max(1, Math.round((Number(box.h) || 0) * ih));
    var cv = document.createElement('canvas');
    cv.width = sw; cv.height = sh;
    cv.getContext('2d').drawImage(fig._img, sx, sy, sw, sh, 0, 0, sw, sh);
    var url;
    try { url = cv.toDataURL('image/jpeg', 0.9); } catch (e) { return null; }
    state.cropCache[key] = url;
    return url;
  }

  function currentItem() {
    var assets = state.boxes.map(function (box) {
      var url = cropFigure(box);
      return url ? { file: url, widthCm: box.widthCm, align: 'flushleft' } : null;
    }).filter(Boolean);
    return { id: 'LOCAL-' + (state.currentId || 'draft'), assets: assets };
  }

  var mathRenderCache = {};
  function renderMathHtml(source, display) {
    var text = String(source == null ? '' : source).trim().replace(/\$/g, '');
    var key = (display ? 'd:' : 'i:') + text;
    if (Object.prototype.hasOwnProperty.call(mathRenderCache, key)) return mathRenderCache[key];
    var html = '';
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        html = window.katex.renderToString(text, {
          displayMode: !!display, throwOnError: false, strict: 'ignore', trust: false, output: 'html'
        });
      } catch (e) { html = ''; }
    }
    if (!html) html = '<code class="q-math-fallback">' + escapeHtml(text) + '</code>';
    mathRenderCache[key] = html;
    return html;
  }

  function renderInlineHtml(source) {
    var tokens = [];
    var withTokens = String(source == null ? '' : source).replace(/\$([^$\n]+?)\$/g, function (_whole, math) {
      tokens.push(math);
      return '\u0001' + (tokens.length - 1) + '\u0001';
    });
    var html = escapeHtml(withTokens)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s（(])_([^_]+)_(?=[\s）)，。；：！？.,;:!?]|$)/g, '$1<em>$2</em>');
    return html.replace(/\u0001(\d+)\u0001/g, function (_whole, index) {
      return renderMathHtml(tokens[Number(index)], false);
    });
  }

  function renderMarkdownBlocks(source) {
    var blocks = String(source == null ? '' : source).replace(/\r\n?/g, '\n').split(/\n{2,}/);
    return blocks.map(function (block) {
      var text = block.trim();
      if (text === '') return '';
      var display = /^\$\$([\s\S]*)\$\$$/.exec(text);
      if (display !== null) return '<div class="q-math-display">' + renderMathHtml(display[1], true) + '</div>';
      var lines = text.split('\n').map(function (line) { return line.replace(/\r$/, ''); });
      var enumMatches = lines.map(function (line) { return /^(\s*)（([0-9]+|[a-zA-Z]+)）\s*(.*)$/.exec(line); });
      if (enumMatches.every(Boolean)) {
        return lines.map(function (line, index) {
          var m = enumMatches[index];
          var level = Math.min(4, Math.floor(m[1].length / 2) + 1);
          return '<div class="q-card-li q-card-li--level' + level + '"><span class="q-card-li-no">' + renderMathHtml('（' + m[2] + '）', false) + '</span><span>' + renderInlineHtml(m[3]) + '</span></div>';
        }).join('');
      }
      if (lines.length > 1 && lines.every(function (line) { return /^\s*\d+\.\s+/.test(line); })) {
        return lines.map(function (line) {
          var m = /^\s*(\d+)\.\s+(.*)$/.exec(line);
          return '<div class="q-card-li"><span class="q-card-li-no">' + m[1] + '.</span><span>' + renderInlineHtml(m[2]) + '</span></div>';
        }).join('');
      }
      if (lines.length > 1 && lines.every(function (line) { return /^\s*[-*]\s+/.test(line); })) {
        return lines.map(function (line) {
          var m = /^\s*[-*]\s+(.*)$/.exec(line);
          return '<div class="q-card-li"><span class="q-card-li-no">•</span><span>' + renderInlineHtml(m[1]) + '</span></div>';
        }).join('');
      }
      if (lines.length >= 2 && lines.every(function (line) { return /^\|.*\|$/.test(line.trim()); })) {
        var rows = lines.filter(function (line) { return !/^\|?\s*:?-{3,}/.test(line.trim()); })
          .map(function (line) { return line.trim().replace(/^\||\|$/g, '').split('|').map(function (cell) { return renderInlineHtml(cell.trim()); }); });
        if (rows.length > 0) {
          return '<div class="q-table-wrap"><table class="q-table">' + rows.map(function (cells, row) {
            return '<tr>' + cells.map(function (cell) { return row === 0 ? '<th>' + cell + '</th>' : '<td>' + cell + '</td>'; }).join('') + '</tr>';
          }).join('') + '</table></div>';
        }
      }
      var html = '';
      lines.forEach(function (line, index) {
        var clean = line.replace(/[ \t]+$/, '');
        if (index > 0) html += '<br>';
        html += renderInlineHtml(clean);
      });
      return '<p class="q-card-p">' + html + '</p>';
    }).join('');
  }

  function figureWidthStyle(rawWidth, entry) {
    var value = String(rawWidth == null ? '' : rawWidth).trim();
    if (value === '') value = String(entry && entry.widthCm ? entry.widthCm : '').trim();
    if (value === '') return '';
    var fraction = /^([\d.]+)\s*\\(?:textwidth|linewidth)$/.exec(value);
    if (fraction) return 'width:' + Math.round(Number(fraction[1]) * 100) + '%;max-width:100%';
    if (/^[\d.]+$/.test(value)) value = value + 'cm';
    return /^(?:[\d.]+(?:cm|mm|in|pt|px|%)|auto)$/.test(value) ? 'width:' + value + ';max-width:100%' : '';
  }

  function renderFigure(item, entry, order, inline, alignOverride, widthOverride) {
    var url = figureUrl(item, entry);
    var widthStyle = figureWidthStyle(widthOverride, entry);
    var candidate = alignOverride || entry.align;
    var align = ['center', 'flushright', 'flushleft'].indexOf(candidate) >= 0 ? candidate : 'flushleft';
    var margin = align === 'flushright' ? '0 0 0 auto' : (align === 'flushleft' ? '0 auto 0 0' : '0 auto');
    var title = '图 ' + (order + 1) + (widthStyle ? ' · ' + widthStyle.replace(/^width:|;.*$/g, '') : '') + ' · ' + align;
    if (inline) {
      return '<a class="q-fig q-fig--inline" href="' + escapeHtml(url) + '" target="_blank" rel="noreferrer" title="' + escapeHtml(title) + '"><img src="' + escapeHtml(url) + '" alt="图 ' + (order + 1) + '" loading="lazy"' + (widthStyle ? ' style="' + widthStyle + '"' : '') + '></a>';
    }
    var wrapperStyle = (widthStyle || 'width:fit-content') + ';display:block;max-width:100%;margin:' + margin;
    return '<div class="q-fig-block q-fig-block--' + align + '" style="' + wrapperStyle + '"><a class="q-fig" href="' + escapeHtml(url) + '" target="_blank" rel="noreferrer" title="' + escapeHtml(title) + '"><img src="' + escapeHtml(url) + '" alt="图 ' + (order + 1) + '" loading="lazy"></a></div>';
  }

  function renderWithFigures(source, item, inline) {
    var figs = figuresOfItem(item);
    var text = String(source == null ? '' : source);
    var token = /［图 (\d+)(?:\|([^|］]*))?(?:\|([^］]*))?］/g;
    var html = '', last = 0, match;
    while ((match = token.exec(text)) !== null) {
      html += renderMarkdownBlocks(text.slice(last, match.index));
      var order = Number(match[1]) - 1;
      var entry = figs[order];
      var align = ['center', 'flushright', 'flushleft'].indexOf(match[2]) >= 0 ? match[2] : 'flushleft';
      var width = String(match[3] == null ? '' : match[3]).trim();
      html += entry === undefined
        ? '<span class="q-chip q-chip--bad">图 ' + (order + 1) + ' 缺失</span>'
        : renderFigure(item, entry, order, !!inline, align, width);
      last = token.lastIndex;
    }
    html += renderMarkdownBlocks(text.slice(last));
    return html;
  }

  // 思考正文里模型常用 \(...\)，渲染前归一为 v3 的 $...$
  function normalizeMathDelims(text) {
    return String(text == null ? '' : text)
      .replace(/\\\(([\s\S]+?)\\\)/g, function (_a, m) { return '$' + m + '$'; })
      .replace(/\\\[([\s\S]+?)\\\]/g, function (_a, m) { return '$$' + m + '$$'; });
  }

  function toV3Markdown(tex, answers) {
    try { return window.GuaMarkdown.toMarkdown(tex, { answers: !!answers }) || ''; } catch (e) { return ''; }
  }
  // GuaMarkdown 会把 djyjiexi / djyda 转成「**解析**」「**答案**：」；
  // 求解器外层已有同名小标题，去掉内层标签避免重复。
  function stripSectionLabel(md, label) {
    return String(md || '').replace(new RegExp('^\\s*\\*\\*' + label + '\\*\\*\\s*[：:]?\\s*'), '');
  }

  function renderQuestionBody(item, overrideTex) {
    var raw = typeof overrideTex === 'string' ? overrideTex : '';
    var markdown = toV3Markdown(raw, false);
    if (markdown.trim() === '') return '<div class="q-card-excerpt">' + escapeHtml(raw || '（题目为空）') + '</div>';
    var blocks = markdown.replace(/\r\n?/g, '\n').split(/\n{2,}/);
    var html = '<div class="q-card-body">';
    for (var i = 0; i < blocks.length; i++) {
      if (/^\s*[A-HＡ-Ｈ][．.、)）]/.test(blocks[i])) {
        html += '<div class="q-card-option">' + renderWithFigures(blocks[i], item, true) + '</div>';
      } else {
        html += renderWithFigures(blocks[i], item);
      }
    }
    html += '</div>';
    var figs = figuresOfItem(item);
    if (figs.length > 0 && !/［图 \d+(?:\|[^］]*)?(?:\|[^］]*)?］/.test(markdown)) {
      html += '<div class="q-card-figs">' + figs.map(function (entry, order) {
        return renderFigure(item, entry, order, false, 'flushleft');
      }).join('') + '</div>';
    }
    return html;
  }

  function renderQuestion(tex) {
    // 与 v3 renderQuestionCard 同构：article.q-card > .q-card-main > .q-card-head + .q-card-body
    var item = currentItem();
    var type = state.draft && state.draft.type
      ? '<span class="q-chip q-chip--type">' + escapeHtml(state.draft.type) + '</span>' : '';
    $('#q-render').innerHTML = '<article class="q-card"><div class="q-card-main">' +
      '<div class="q-card-head"><span class="q-card-id">' + escapeHtml(item.id) + '</span>' + type + '</div>' +
      renderQuestionBody(item, tex) + '</div></article>';
  }
  function renderAnalysis(result) {
    var item = currentItem();
    var html = '';
    var ansTex = result.answerTex ? stripSectionLabel(toV3Markdown(result.answerTex, true), '答案') : '';
    var ans = ansTex || normalizeMathDelims(result.answer || '');
    if (ans.trim()) {
      html += '<div class="workbench-solve-section"><h4>答案</h4><div class="q-card-body">' + renderMarkdownBlocks(ans) + '</div></div>';
    }
    var jxTex = result.analysisTex ? stripSectionLabel(toV3Markdown(result.analysisTex, true), '解析') : '';
    var jx = jxTex || normalizeMathDelims(result.analysisText || '');
    html += '<div class="workbench-solve-section"><h4>解析</h4><div class="q-card-body">' +
      (renderMarkdownBlocks(jx) || '<p class="placeholder">模型未返回解析正文，请查看下方源码或重试。</p>') + '</div></div>';
    $('#a-render').innerHTML = html;
  }

  // ---------- 结果解析 ----------
  function normalizeResultText(result) {
    if (!result || typeof result !== 'object') return result;
    ['answer', 'analysis', 'tex_answer', 'tex_jiexi'].forEach(function (f) {
      var v = result[f];
      if (typeof v === 'string') result[f] = v.replace(/\\n(?![A-Za-z])/g, '\n');
    });
    return result;
  }

  // 修复被 JSON 吞掉的 LaTeX 反斜杠（\b \f \r \t）
  function repairBackslashes(obj) {
    var table = { '\x08': '\\b', '\x0c': '\\f', '\x0d': '\\r', '\x09': '\\t' };
    function walk(v) {
      if (typeof v === 'string') {
        return v.replace(/[\x08\x0c\x0d\x09]/g, function (c) { return table[c] || c; });
      }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') { Object.keys(v).forEach(function (k) { v[k] = walk(v[k]); }); return v; }
      return v;
    }
    return walk(obj);
  }

  var JSON_KEYS = ['answer', 'analysis', 'tex_answer', 'tex_jiexi', 'warn', 'type', 'id',
    'question_tex', 'questionTex', 'answerTex', 'analysisTex'];
  var BS = String.fromCharCode(92);
  var LF = String.fromCharCode(10);
  var DQ = String.fromCharCode(34);
  var LB = String.fromCharCode(123);
  var RB = String.fromCharCode(125);

  function stripFence(s) {
    var t = String(s == null ? '' : s).trim();
    if (t.slice(0, 3) === '```') {
      var nl = t.indexOf(LF);
      if (nl >= 0) t = t.slice(nl + 1);
    }
    if (t.slice(-3) === '```') t = t.slice(0, -3);
    return t.trim();
  }

  // 从 start 起找配对的右花括号；-1 表示输出被截断
  function balancedEnd(s, start) {
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (code === 92) { esc = true; continue; }
        if (code === 34) inStr = false;
        continue;
      }
      if (code === 34) inStr = true;
      else if (code === 123) depth++;
      else if (code === 125) { depth--; if (depth === 0) return i + 1; }
    }
    return -1;
  }

  // 模型常把真实换行写进 JSON 字符串，这里转成合法转义
  function sanitizeJsonControls(s) {
    var out = '', inStr = false, esc = false;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i), c = s[i];
      if (!inStr) {
        out += c;
        if (code === 34) inStr = true;
        continue;
      }
      if (esc) { out += c; esc = false; continue; }
      if (code === 92) { out += c; esc = true; continue; }
      if (code === 34) { out += c; inStr = false; continue; }
      if (code === 10) { out += BS + 'n'; continue; }
      if (code === 13) { out += BS + 'r'; continue; }
      if (code === 9) { out += BS + 't'; continue; }
      if (code < 32) { out += ' '; continue; }
      out += c;
    }
    return out;
  }

  // 截断时补齐未闭合的字符串与花括号
  function balanceJson(s) {
    var depth = 0, inStr = false, esc = false;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (code === 92) { esc = true; continue; }
        if (code === 34) inStr = false;
        continue;
      }
      if (code === 34) inStr = true;
      else if (code === 123) depth++;
      else if (code === 125) depth--;
    }
    var tail = inStr ? DQ : '';
    for (var d = 0; d < depth; d++) tail += RB;
    return s + tail;
  }

  function extractJson(text) {
    var s = stripFence(text);
    if (!s) throw new Error('模型没有返回内容');
    var starts = [];
    for (var k = 0; k < s.length; k++) if (s.charCodeAt(k) === 123) starts.push(k);
    if (!starts.length) throw new Error('返回内容里没有 JSON 对象（原文开头：' + s.slice(0, 100).split(LF).join(' ') + '）');

    var lastErr = null, fallback = null, fallbackTrunc = false;
    for (var si = 0; si < starts.length && si < 40; si++) {
      var end = balancedEnd(s, starts[si]);
      var piece = end > 0 ? s.slice(starts[si], end) : s.slice(starts[si]);
      var clean = sanitizeJsonControls(piece);
      var tries = [{ s: piece, t: false }, { s: clean, t: false }];
      if (end < 0) tries.push({ s: balanceJson(clean), t: true });
      for (var ti = 0; ti < tries.length; ti++) {
        try {
          var obj = JSON.parse(tries[ti].s);
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
          var hit = JSON_KEYS.some(function (key) { return Object.prototype.hasOwnProperty.call(obj, key); });
          if (hit) {
            // 补齐才有意义的标记：让上层能识别“这是半截结果”，杜绝静默交付
            if (tries[ti].t) { obj.__truncated = true; obj.__rawTail = s.slice(-160); }
            return obj;
          }
          if (!fallback) { fallback = obj; fallbackTrunc = tries[ti].t; }
        } catch (e) { lastErr = e; }
      }
    }
    if (fallback) { if (fallbackTrunc) fallback.__truncated = true; return fallback; }
    throw new Error('JSON 解析失败：' + (lastErr ? lastErr.message : '格式不正确') +
      '（原文开头：' + s.slice(0, 160).split(LF).join(' ') + '…）');
  }

  // 把模型返回整理成统一结构（只保留 v3 预设）
  function normalizeToDraft(raw) {
    var r;
    try { r = repairBackslashes(extractJson(raw)); }
    catch (e) {
      var plain = String(raw || '').trim();
      if (!plain) throw e;
      return {
        questionTex: wrapProblem('（题干见所传图片）'),
        answerTex: '',
        analysisTex: '',
        analysisText: plain,
        answer: pickAnswerFromText(plain),
        warn: state.usedReasoning
          ? '模型仅返回思考内容、未按 JSON 输出，已按纯文本展示解析，请核对。'
          : '模型未按要求返回 JSON，已按纯文本展示解析，请核对。',
        type: '',
        truncated: state.lastFinish === 'length'
      };
    }
    r = normalizeResultText(r);
    return {
      questionTex: wrapProblem(r.question_tex || ''),
      answerTex: (r.type === '选择题') ? '' : (r.tex_answer || ''),
      analysisTex: r.tex_jiexi || '',
      analysisText: r.analysis || '',
      answer: r.answer || '',
      warn: r.warn || '',
      type: r.type || '',
      truncated: !!r.__truncated
    };
  }

  // 截断后是否缺了关键内容：题干空、解析空、或 GuaTeX 环境没闭合
  function isIncompleteDraft(d) {
    var q = String(d.questionTex || '').replace(/\\(begin|end)\{djyproblem\}/g, '').trim();
    if (!q) return true;
    var body = String(d.analysisTex || '');
    if (!body.trim() && !String(d.analysisText || '').trim()) return true;
    if (/\\begin\{djyjiexi\}/.test(body) && !/\\end\{djyjiexi\}/.test(body)) return true;
    if (/\\begin\{djyda\}/.test(String(d.answerTex || '')) && !/\\end\{djyda\}/.test(String(d.answerTex || ''))) return true;
    return false;
  }

  function wrapProblem(body) {
    var b = String(body || '').trim();
    if (/^\\begin\{djyproblem\}/.test(b)) return b;
    return '\\begin{djyproblem}\n' + b + '\n\\end{djyproblem}';
  }
  function stripAnswers(text) {
    return String(text || '').replace(/【答案】[\s\S]*?(?=【|$)/g, '').trim();
  }
  function stripTex(s) {
    return String(s || '').replace(/\\djyda\{([\s\S]*)\}/, '$1').replace(/[{}]/g, '').trim();
  }
  function pickAnswerFromText(text) {
    var m = /【答案】\s*([\s\S]*?)(?:\n\n|【解析】|$)/.exec(String(text || ''));
    return m ? m[1].trim() : '';
  }

  // ---------- API 调用 ----------
  function buildMessages(figures) {
    // 完全按 v3：无 system 消息，提示词全文放 user，图片随后
    return window.SolverPrompts.buildMessages(figures, {
      id: 'LOCAL-' + Date.now(),
      type: '未分类',
      qtex: '（题干见随附图片，请先逐字转写为 GuaTeX）'
    });
  }

  var activeAbort = null;
  function apiChat(messages, model, onProgress) {
    var url = String(cfg.baseUrl || '').replace(/\/+$/, '') + '/chat/completions';
    var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 900000) : null;
    activeAbort = ctrl;
    onProgress && onProgress(45, '请求已发出…');
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + effectiveApiKey()
      },
      body: JSON.stringify({ model: model, messages: messages, temperature: 0.1, stream: false }),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (resp) {
      onProgress && onProgress(70, '读取模型返回…');
      if (!resp.ok) {
        return resp.text().then(function (t) {
          var msg = '';
          try { msg = (JSON.parse(t).error || {}).message || ''; } catch (e) { msg = t.slice(0, 160); }
          var hint = resp.status === 401 ? 'API Key 无效或已过期，请在设置里检查。'
            : resp.status === 429 ? '请求过于频繁或额度不足，请稍后重试。'
            : resp.status === 400 ? '请求参数有误：可能是模型不支持图片输入，请在设置里换用视觉模型。'
            : '接口返回错误 ' + resp.status;
          throw new Error(hint + (msg ? '（' + msg + '）' : ''));
        });
      }
      return resp.text().then(function (t) {
        try { return JSON.parse(t); }
        catch (e) { throw new Error('接口返回的不是 JSON（可能是网关错误页）：' + t.slice(0, 160)); }
      });
    }).then(function (data) {
      var choice = data && data.choices && data.choices[0];
      if (!choice) throw new Error('模型返回为空，请重试');
      var msg = choice.message || {};
      var content = (msg.content != null) ? msg.content : (choice.text != null ? choice.text : '');
      content = String(content == null ? '' : content);
      var reasoning = String(msg.reasoning_content || choice.reasoning_content || '');
      state.lastFinish = choice.finish_reason || '';
      if (!content.trim()) {
        if (reasoning.trim()) {
          // 该接口把全部输出放进 reasoning_content、content 为空：接过来继续求解，不直接判失败
          state.usedReasoning = true;
          state.lastRaw = reasoning;
          return reasoning;
        }
        state.lastRaw = '[空返回] finish_reason=' + (state.lastFinish || '未知');
        throw new Error('模型没有返回内容（finish_reason=' + (state.lastFinish || '未知') + '）。请调大输出上限后重试。');
      }
      state.lastRaw = content;
      return content;
    }).catch(function (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时（15 分钟）或已取消，请重试');
      throw err;
    }).then(function (v) {
      if (timer) clearTimeout(timer);
      if (activeAbort === ctrl) activeAbort = null;
      return v;
    }, function (err) {
      if (timer) clearTimeout(timer);
      if (activeAbort === ctrl) activeAbort = null;
      throw err;
    });
  }

  // ---------- 求解流程 ----------
  function setLoading(on, pct, text) {
    var btn = $('#solve');
    // 加载态下这个按钮就是「点此取消」，必须保持可点击
    btn.disabled = !on && state.figures.length === 0;
    btn.classList.toggle('btn--loading', !!on);
    btn.textContent = on ? '点此取消' : '开始求解';
    var box = $('#progress');
    box.hidden = !on;
    if (on) {
      if (!solveStart) startSolveTimer();
      $('#progress-bar').style.width = (pct || 0) + '%';
      $('#progress-text').textContent = '求解中 · ' + (text || '准备中…');
      tickSolveTimer();
    } else {
      stopSolveTimer();
      solveStart = 0;
    }
  }

  function solve() {
    if (activeAbort) { activeAbort.abort(); activeAbort = null; setLoading(false); toast('已取消本次求解'); return; }
    if (!effectiveApiKey()) { toast('还没设置 API Key', '点右上角「设置」填入 DeepSeek 密钥', true); openSettings(); return; }
    if (state.figures.length === 0) return;
    var model = cfg.model;
    state.lastRaw = ''; state.lastFinish = ''; state.usedReasoning = false; // 每次求解清空，避免错误详情串台
    setLoading(true, 10, '组装提示词…');
    var messages = buildMessages(state.figures);
    setLoading(true, 30, '图片已就绪…');

    apiChat(messages, model, function (pct, text) { setLoading(true, pct, text); })
      .then(function (content) {
        setLoading(true, 90, '整理解析…');
        var draft = normalizeToDraft(content);
        if (draft.truncated && isIncompleteDraft(draft)) {
          throw new Error('模型输出被截断，解析不完整。请换用非推理视觉模型，或把题目拆小后重试。');
        }
        if (draft.truncated) {
          draft.warn = [draft.warn, '⚠ 模型输出被截断，结果可能不完整；请换用非推理视觉模型或拆小题目后重试。'].filter(Boolean).join('\n');
        }
        state.draft = draft;
        state.currentId = null;

        renderQuestion(draft.questionTex);
        $('#q-source').textContent = draft.questionTex;
        renderAnalysis(draft);
        $('#a-source').textContent = [
          draft.answerTex ? '【答案源码】\n' + draft.answerTex : '',
          draft.analysisTex ? '【解析源码】\n' + draft.analysisTex : '',
          draft.analysisText ? '【解析纯文本】\n' + draft.analysisText : ''
        ].filter(Boolean).join('\n\n') || '（空）';
        $('#a-result').innerHTML = renderInlineHtml(draft.answer || '—');

        var warn = $('#warn-panel');
        if (draft.warn) { warn.hidden = false; $('#warn-body').textContent = draft.warn; }
        else warn.hidden = true;

        $('#save').disabled = false;
        $('#export').disabled = false;
        var usedMs = Date.now() - solveStart;
        recordSolveTime(usedMs);
        setLoading(false);
        toast(draft.truncated ? '求解完成 · 内容可能不完整' : '求解完成', '用时 ' + fmtDuration(usedMs) + ' · 核对后可存入历史');
      })
      .catch(function (err) {
        setLoading(false);
        var msg = err.message || String(err);
        if (state.lastFinish === 'length' && /JSON|截断|括号/.test(msg)) {
          msg = '模型输出被截断。请换用非推理视觉模型，或把题目拆小后重试。';
        }
        toast('求解失败', msg.length > 70 ? msg.slice(0, 70) + '…' : msg, true);
        var warn = $('#warn-panel');
        warn.hidden = false;
        $('#warn-body').textContent = '【错误详情】' + msg +
          '\n\n【模型原始返回末尾 1200 字】\n' + (state.lastRaw || '（无返回内容）').slice(-1200);
      });
  }

  // ---------- 存历史 / 导出 ----------
  var MAX_HISTORY = 30;
  function saveHistory() {
    if (!state.draft) return;
    var record = {
      id: 'h-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      createdAt: new Date().toISOString(),
      figures: state.figures.map(function (f) {
        return { id: f.id, name: f.name, dataUrl: f.dataUrl, w: f.w, h: f.h, mime: f.mime,
          origW: f.origW, origH: f.origH };
      }),
      boxes: state.boxes.slice(),
      questionTex: state.draft.questionTex,
      answerTex: state.draft.answerTex,
      analysisTex: state.draft.analysisTex,
      analysisText: state.draft.analysisText || '',
      answer: state.draft.answer,
      warn: state.draft.warn || '',
      truncated: !!state.draft.truncated,
      model: cfg.model
    };
    dbAll().then(function (rows) {
      rows.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
      var extra = Math.max(0, rows.length + 1 - MAX_HISTORY);
      return Promise.all(rows.slice(0, extra).map(function (r) { return dbDelete(r.id); }));
    }).then(function () {
      return dbPut(record);
    }).then(function () {
      state.currentId = record.id;
      loadHistory();
      toast('已存入历史', '最多保留 ' + MAX_HISTORY + ' 条，仅存本机浏览器');
    }).catch(function (err) {
      var em = err && err.message ? String(err.message) : '';
      var msg = (err && err.name === 'QuotaExceededError') || /quota|storage/i.test(em)
        ? '浏览器存储已满：请在历史面板点「清空」后重试，或删除部分旧记录。'
        : (em || String(err));
      toast('保存失败', msg, true);
    });
  }

  function loadHistory() {
    dbAll().then(function (rows) {
      rows.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
      $('#hist-count').textContent = rows.length + ' 条';
      var list = $('#hist-list');
      if (!rows.length) { list.innerHTML = '<p class="hist-empty">还没有历史记录。求解后点「存入历史」。</p>'; return; }
      list.innerHTML = rows.map(function (r) {
        var summary = String(r.questionTex || '').replace(/\\begin\{djyproblem\}|\\end\{djyproblem\}|\\djyda\{[\s\S]*?\}/g, '').replace(/\\[a-zA-Z]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
        var d = new Date(r.createdAt);
        var date = (d.getMonth() + 1) + '-' + d.getDate() + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        return '<div class="hist-item" data-id="' + r.id + '">' +
          '<span class="hist-item__date">' + date + '</span>' +
          '<div class="hist-item__body"><b>' + escapeHtml(summary || '（无题干）') + '</b><span>' + escapeHtml(r.model || '') + '</span></div>' +
          '<button class="hist-item__del" data-del="' + r.id + '" title="删除" aria-label="删除">×</button></div>';
      }).join('');
    }).catch(function (err) { toast('读取历史失败', err.message || String(err), true); });
  }

  function restoreHistory(id) {
    dbAll().then(function (rows) {
      var r = rows.filter(function (x) { return x.id === id; })[0];
      if (!r) return;
      state.figures = (r.figures || []).slice();
      state.boxes = (r.boxes || []).slice();
      state.activeFig = 0;
      state.currentId = r.id;
      state.draft = {
        questionTex: r.questionTex, answerTex: r.answerTex, analysisTex: r.analysisTex,
        analysisText: r.analysisText || '', answer: r.answer, warn: r.warn || '',
        truncated: !!r.truncated
      };
      renderFigList(); renderCanvas();
      renderQuestion(r.questionTex); $('#q-source').textContent = r.questionTex || '';
      renderAnalysis(state.draft);
      $('#a-source').textContent = [
        r.answerTex ? '【答案源码】\n' + r.answerTex : '',
        r.analysisTex ? '【解析源码】\n' + r.analysisTex : '',
        r.analysisText ? '【解析纯文本】\n' + r.analysisText : ''
      ].filter(Boolean).join('\n\n') || '（空）';
      $('#a-result').innerHTML = renderInlineHtml(r.answer || '—');
      $('#solve').disabled = state.figures.length === 0;
      $('#save').disabled = false; $('#export').disabled = false;
      var warn = $('#warn-panel');
      if (r.warn) { warn.hidden = false; $('#warn-body').textContent = r.warn; } else warn.hidden = true;
      toast('已载入历史记录', '可继续编辑或重新求解', false);
    }).catch(function (err) { toast('载入历史失败', err.message || String(err), true); });
  }

  function exportGua() {
    if (!state.draft) return;
    var DPI = 96;
    function pt(v) { return (Number(v) * 72 / DPI).toFixed(1) + 'pt'; }
    var lines = [
      '% DaGua 物理题求解器导出 · ' + new Date().toISOString(),
      '% 使用前把原图另存为 fig-1.png / fig-2.png … 放在本 .tex 同目录；下列 includegraphics 已按框选坐标裁剪。'
    ];
    state.figures.forEach(function (f, i) {
      lines.push('% 原图 ' + (i + 1) + '：' + f.name + '（' + f.w + '×' + f.h + '）');
    });
    state.boxes.forEach(function (b, i) {
      var figIdx = -1;
      state.figures.forEach(function (f, k) { if (f.id === b.figId) figIdx = k; });
      var fig = figIdx >= 0 ? state.figures[figIdx] : null;
      var fw = fig ? fig.w : 1000, fh = fig ? fig.h : 1000;
      var left = (Number(b.x) || 0) * fw;
      var right = (1 - (Number(b.x) || 0) - (Number(b.w) || 0)) * fw;
      var top = (Number(b.y) || 0) * fh;
      var bottom = (1 - (Number(b.y) || 0) - (Number(b.h) || 0)) * fh;
      lines.push('% 图 ' + (i + 1) + '：box(' + [b.x, b.y, b.w, b.h].join(',') + ') widthCm=' + b.widthCm);
      lines.push('\\includegraphics[width=' + (Number(b.widthCm) || 8) + 'cm,clip,trim=' +
        [pt(left), pt(bottom), pt(right), pt(top)].join(' ') + ']{fig-' + (figIdx + 1) + '.png}');
    });
    var text = [
      lines.join('\n'),
      state.draft.questionTex,
      state.draft.answerTex,
      state.draft.analysisTex
    ].filter(Boolean).join('\n\n');
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'solver-' + Date.now() + '.tex';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // ---------- 设置弹窗 ----------
  function updateKeyMode() {
    var el = $('#cfg-key-mode');
    if (el) el.textContent = '当前使用：' + ($('#cfg-use-default').checked ? '服务端默认密钥' : '自定义密钥');
  }
  function formApiKey(status) {
    var useDefault = $('#cfg-use-default').checked;
    if (!useDefault) return $('#cfg-key').value.trim();
    if (!SERVER_DEFAULT_API_KEY) {
      if (status) { status.className = 'err'; status.textContent = '本机未配置默认密钥（请改用自定义 API Key）'; }
      return '';
    }
    var pwd = $('#cfg-admin').value.trim();
    if (!pwd && cfg.useDefaultKey) return SERVER_DEFAULT_API_KEY;
    if (pwd && pwd === ADMIN_PASSWORD) return SERVER_DEFAULT_API_KEY;
    if (status) { status.className = 'err'; status.textContent = '管理员密码不正确'; }
    return '';
  }
  function openSettings() {
    $('#cfg-url').value = cfg.baseUrl;
    $('#cfg-key').value = cfg.apiKey;
    $('#cfg-model').value = cfg.model;
    $('#cfg-use-default').checked = !!cfg.useDefaultKey;
    $('#cfg-admin').value = '';
    $('#cfg-status').textContent = '';
    updateKeyMode();
    $('#settings-mask').classList.add('is-open');
    $('#settings-mask').setAttribute('aria-hidden', 'false');
    setTimeout(function () { $('#cfg-key').focus(); }, 30);
  }
  function closeSettings() {
    $('#settings-mask').classList.remove('is-open');
    $('#settings-mask').setAttribute('aria-hidden', 'true');
  }

  function testConnection() {
    var url = String($('#cfg-url').value).replace(/\/+$/, '') + '/chat/completions';
    var model = $('#cfg-model').value.trim() || DEFAULT_CFG.model;
    var status = $('#cfg-status');
    var key = formApiKey(status);
    if (!key) {
      if (!$('#cfg-use-default').checked) { status.className = 'err'; status.textContent = '请先填 API Key'; }
      return;
    }
    status.className = ''; status.textContent = '测试中…';
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model: model, messages: [{ role: 'user', content: '只回复：OK' }], stream: false, max_tokens: 1, temperature: 0 })
    }).then(function (resp) {
      if (!resp.ok) return resp.text().then(function (t) {
        var m = ''; try { m = (JSON.parse(t).error || {}).message || ''; } catch (e) { m = t.slice(0, 100); }
        throw new Error('HTTP ' + resp.status + ' ' + m);
      });
      return resp.json();
    }).then(function (data) {
      var c = data && data.choices && data.choices[0];
      status.className = 'ok';
      status.textContent = '连接成功 · 模型 ' + (data.model || model) + ' · 回复：' + String(c && c.message ? c.message.content : '').slice(0, 20);
    }).catch(function (err) {
      status.className = 'err';
      status.textContent = '连接失败：' + (err.message || String(err));
    });
  }

  // ---------- 事件绑定 ----------
  function bind() {
    var drop = $('#drop'), file = $('#file');
    drop.addEventListener('click', function () { file.click(); });
    drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
    file.addEventListener('change', function () { addFiles(file.files); file.value = ''; });

    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('is-over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('is-over'); });
    });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer) addFiles(e.dataTransfer.files); });

    document.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      var files = [];
      Array.prototype.forEach.call(items, function (it) {
        if (it.type && it.type.indexOf('image/') === 0) {
          var f = it.getAsFile(); if (f) files.push(f);
        }
      });
      if (files.length) { e.preventDefault(); addFiles(files); }
    });

    $('#fig-list').addEventListener('click', function (e) {
      var del = e.target.getAttribute('data-del');
      if (del !== null) {
        var idx = Number(del);
        var removed = state.figures[idx];
        state.figures.splice(idx, 1);
        state.boxes = state.boxes.filter(function (b) { return b.figId !== removed.id; });
        if (state.activeFig >= state.figures.length) state.activeFig = Math.max(0, state.figures.length - 1);
        renderFigList(); renderCanvas();
        $('#solve').disabled = state.figures.length === 0;
        return;
      }
      var item = e.target.closest('.fig-item');
      if (item) { state.activeFig = Number(item.getAttribute('data-idx')); renderFigList(); renderCanvas(); }
    });

    bindCanvas();

    $('#fig-tabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-figtab]');
      if (!b) return;
      state.activeFig = Number(b.getAttribute('data-figtab'));
      drag = null;
      $('#box-add').disabled = true; $('#box-clear').disabled = true; $('#box-coord').textContent = '未框选';
      renderFigList(); renderCanvas();
    });

    $('#box-add').addEventListener('click', function () {
      if (!drag || drag.w < 0.01 || drag.h < 0.01) return;
      var fig = state.figures[state.activeFig];
      if (!fig) return;
      var widthCm = Number($('#width-cm').value) || 8;
      state.boxes.push({ figId: fig.id, x: drag.x, y: drag.y, w: drag.w, h: drag.h, widthCm: widthCm });
      toast('已记录题图', 'box(' + [drag.x, drag.y, drag.w, drag.h].map(function (v) { return v.toFixed(2); }).join(',') + ') · ' + widthCm + 'cm');
      drag = null; renderCanvas();
      $('#box-add').disabled = true; $('#box-clear').disabled = true; $('#box-coord').textContent = '未框选';
    });
    $('#box-clear').addEventListener('click', function () {
      drag = null; renderCanvas(); $('#box-add').disabled = true; $('#box-clear').disabled = true; $('#box-coord').textContent = '未框选';
    });

    $('#solve').addEventListener('click', solve);
    $('#clear').addEventListener('click', function () {
      state.figures = []; state.boxes = []; state.draft = null; state.activeFig = 0;
      drag = null;
      $('#box-add').disabled = true; $('#box-clear').disabled = true; $('#box-coord').textContent = '未框选';
      renderFigList(); renderCanvas();
      $('#solve').disabled = true; $('#save').disabled = true; $('#export').disabled = true;
      $('#q-render').innerHTML = '<p class="placeholder">求解后在此显示题目。</p>';
      $('#a-render').innerHTML = '<p class="placeholder">求解后在此显示标准解析。</p>';
      $('#q-source').textContent = '等待求解…'; $('#a-source').textContent = '等待求解…';
      $('#a-result').textContent = '—'; $('#warn-panel').hidden = true;
    });

    $('#save').addEventListener('click', saveHistory);
    $('#export').addEventListener('click', exportGua);
    $('#hist-clear').addEventListener('click', function () {
      if (!confirm('确定清空全部历史记录？此操作不可撤销。')) return;
      dbAll().then(function (rows) {
        return Promise.all(rows.map(function (r) { return dbDelete(r.id); }));
      }).then(function () {
        state.currentId = null; loadHistory(); toast('历史已清空');
      }).catch(function (err) { toast('清空失败', err.message || String(err), true); });
    });

    $('#hist-list').addEventListener('click', function (e) {
      var del = e.target.getAttribute('data-del');
      if (del) {
        e.stopPropagation();
        if (confirm('确定删除这条历史记录？')) {
          dbDelete(del).then(function () { if (state.currentId === del) state.currentId = null; loadHistory(); });
        }
        return;
      }
      var item = e.target.closest('.hist-item');
      if (item) restoreHistory(item.getAttribute('data-id'));
    });

    // Tab 切换
    $$('[data-qtab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $$('[data-qtab]').forEach(function (b) {
          var on = b === btn; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on));
        });
        $('#q-render').hidden = btn.dataset.qtab !== 'render';
        $('#q-source').hidden = btn.dataset.qtab !== 'source';
      });
    });
    $$('[data-atab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $$('[data-atab]').forEach(function (b) {
          var on = b === btn; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on));
        });
        $('#a-render').hidden = btn.dataset.atab !== 'render';
        $('#a-source').hidden = btn.dataset.atab !== 'source';
      });
    });

    // 顶栏
    $$('[data-accent-set]').forEach(function (b) {
      b.addEventListener('click', function () { saveCfg({ accent: b.dataset.accentSet }); });
    });
    $('#tone-btn').addEventListener('click', function () {
      saveCfg({ tone: (cfg.tone || 'light') === 'dark' ? 'light' : 'dark' });
      renderCanvas();
    });

    // 设置
    $('#settings-open').addEventListener('click', openSettings);
    $('#cfg-cancel').addEventListener('click', closeSettings);
    $('#cfg-test').addEventListener('click', testConnection);
    $('#cfg-use-default').addEventListener('change', updateKeyMode);
    $('#cfg-save').addEventListener('click', function () {
      var status = $('#cfg-status');
      var useDefault = $('#cfg-use-default').checked;
      var key = formApiKey(status);
      if (!key) {
        if (!useDefault) { status.className = 'err'; status.textContent = '请先填 API Key'; }
        return;
      }
      saveCfg({
        baseUrl: $('#cfg-url').value.trim() || DEFAULT_CFG.baseUrl,
        apiKey: $('#cfg-key').value.trim(),
        model: $('#cfg-model').value.trim() || DEFAULT_CFG.model,
        useDefaultKey: useDefault
      });
      closeSettings();
      toast('设置已保存', useDefault ? '当前使用服务端默认密钥' : '密钥只存在本机浏览器');
    });
    $('#settings-mask').addEventListener('click', function (e) { if (e.target === this) closeSettings(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSettings(); });
  }

  // ---------- 启动 ----------
  function init() {
    updateModelChip();
    applyTheme();
    bind();
    loadHistory();
    if (!effectiveApiKey()) {
      toast('先设置接口', '右上角「设置」填入 API Key');
    }
  }

  init();
})();
