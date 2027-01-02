/*
 * v4 前端壳（M3→M7 融合）：统一请求 / el·esc / toast·modal·confirm / 视图注册与整页视图路由 /
 * 左下角用户坞（用户信息 + 协作/管理菜单 + 改密/退出）/ 统一分页器 / 首页问候语称谓。
 * 不引第三方库、不打包；所有用户文本用 textContent / esc 转义。
 */
(function () {
    'use strict';

    var API = '/physics-bank-v4';
    var views = [];
    var state = { user: null, capabilities: [], view: null, returnHash: '' };

    function el(tag, attrs, children) {
        var node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                var value = attrs[key];
                if (value === undefined || value === null || value === false) return;
                if (key === 'class') node.className = value;
                else if (key === 'text') node.textContent = String(value);
                else if (key === 'html') node.innerHTML = value; // 仅内部固定模板用
                else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2), value);
                else if (value === true) node.setAttribute(key, '');
                else node.setAttribute(key, String(value));
            });
        }
        appendChildren(node, children);
        return node;
    }

    function appendChildren(node, children) {
        if (children === undefined || children === null) return;
        if (Array.isArray(children)) {
            children.forEach(function (child) { appendChildren(node, child); });
            return;
        }
        if (children instanceof Node) node.appendChild(children);
        else node.appendChild(document.createTextNode(String(children)));
    }

    function esc(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function api(path, options) {
        var opts = options || {};
        var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined) {
            init.headers['content-type'] = 'application/json';
            init.body = JSON.stringify(opts.body);
        }
        return fetch(API + path, init).then(function (res) {
            return res.text().then(function (text) {
                var json = null;
                try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
                return { ok: res.ok, status: res.status, json: json };
            });
        });
    }

    function apiRaw(url) {
        return fetch(url, { credentials: 'same-origin' }).then(function (res) {
            return res.text().then(function (text) {
                var json = null;
                try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
                return { ok: res.ok, status: res.status, json: json };
            });
        });
    }

    function errorMessage(res, fallback) {
        if (res && res.json && res.json.error && res.json.error.message) return res.json.error.message;
        if (res && res.json && typeof res.json.message === 'string' && res.json.message) return res.json.message;
        return fallback || '请求失败（' + (res && res.status) + '）';
    }

    function toast(message, kind) {
        var host = document.querySelector('.v4-toast-host');
        if (!host) {
            host = el('div', { class: 'v4-toast-host', 'aria-live': 'polite' });
            document.body.appendChild(host);
        }
        var node = el('div', { class: 'v4-toast' + (kind ? ' v4-toast--' + kind : ''), role: 'status' }, message);
        host.appendChild(node);
        setTimeout(function () {
            node.classList.add('v4-toast--out');
            setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 220);
        }, 2600);
    }

    function closeModal(overlay) {
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function modal(options) {
        var opts = options || {};
        var box = el('div', { class: 'v4-modal' + (opts.wide ? ' v4-modal--wide' : ''), role: 'dialog', 'aria-modal': 'true' });
        var head = el('div', { class: 'v4-modal-head' }, [
            el('h3', { class: 'v4-modal-title', text: opts.title || '' }),
            el('button', { type: 'button', class: 'v4-icon-btn', title: '关闭', 'aria-label': '关闭', onclick: function () { close(); } }, '×')
        ]);
        var body = el('div', { class: 'v4-modal-body' });
        appendChildren(body, opts.content);
        var foot = el('div', { class: 'v4-modal-foot' });
        var overlay = el('div', { class: 'v4-modal-overlay' });

        function close() {
            document.removeEventListener('keydown', onKey);
            closeModal(overlay);
        }
        function onKey(event) { if (event.key === 'Escape') close(); }
        (opts.actions || []).forEach(function (action) {
            var button = el('button', {
                type: 'button',
                class: 'v4-btn' + (action.primary ? ' v4-btn--primary' : '') + (action.danger ? ' v4-btn--danger' : ''),
                onclick: function () { if (action.onClick) action.onClick(close, button); }
            }, action.label);
            foot.appendChild(button);
        });
        box.appendChild(head);
        box.appendChild(body);
        box.appendChild(foot);
        overlay.appendChild(box);
        overlay.addEventListener('click', function (event) { if (event.target === overlay) close(); });
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onKey);
        return { close: close, root: box, body: body, foot: foot };
    }

    function confirmDialog(message, options) {
        var opts = options || {};
        return new Promise(function (resolve) {
            var settled = false;
            modal({
                title: opts.title || '请确认',
                content: [el('p', { class: 'v4-text', text: message })],
                actions: [
                    { label: '取消', onClick: function (close) { settled = true; close(); resolve(false); } },
                    { label: opts.okLabel || '确定', primary: !opts.danger, danger: opts.danger === true, onClick: function (close) { settled = true; close(); resolve(true); } }
                ]
            });
            setTimeout(function () {
                if (!settled) {
                    var observer = setInterval(function () {
                        if (!document.querySelector('.v4-modal-overlay')) {
                            clearInterval(observer);
                            if (!settled) { settled = true; resolve(false); }
                        }
                    }, 120);
                }
            }, 0);
        });
    }

    /* ------------------------------------------------------------------ 统一分页器 */

    function pager(opts) {
        var o = opts || {};
        var total = Math.max(0, Number(o.total) || 0);
        var pageSize = Number(o.pageSize) || 20;
        var pages = Math.max(1, Number(o.pages) || Math.max(1, Math.ceil(total / pageSize)));
        var page = Math.min(pages, Math.max(1, Number(o.page) || 1));
        var sizes = Array.isArray(o.sizes) ? o.sizes : [10, 20, 50, 100];
        var root = el('div', { class: 'v4-pager' });
        root.appendChild(el('div', { class: 'v4-pager-info', text: '共 ' + total + ' 条 · 第 ' + page + ' / ' + pages + ' 页' }));
        var controls = el('div', { class: 'v4-pager-controls' });
        if (typeof o.onSize === 'function') {
            var sel = el('select', { class: 'v4-select v4-select--sm', 'aria-label': '每页条数' });
            sizes.forEach(function (sz) {
                var opt = el('option', { value: String(sz), text: '每页 ' + sz + ' 条' });
                if (sz === pageSize) opt.selected = true;
                sel.appendChild(opt);
            });
            sel.addEventListener('change', function () { o.onSize(Number(sel.value)); });
            controls.appendChild(sel);
        }
        function navBtn(label, target, disabled, current) {
            return el('button', {
                type: 'button',
                class: 'v4-btn v4-btn--sm v4-pager-btn' + (current ? ' is-current' : ''),
                disabled: Boolean(disabled),
                'aria-current': current ? 'page' : undefined,
                onclick: function () { if (!disabled && target !== page && typeof o.onPage === 'function') o.onPage(target); }
            }, label);
        }
        var nav = el('div', { class: 'v4-pager-nav' });
        nav.appendChild(navBtn('‹ 上一页', page - 1, page <= 1, false));
        var nums = [1, page - 1, page, page + 1, pages].filter(function (n) { return n >= 1 && n <= pages; });
        var uniq = [];
        nums.sort(function (a, b) { return a - b; }).forEach(function (n) { if (uniq.indexOf(n) === -1) uniq.push(n); });
        var prev = 0;
        uniq.forEach(function (n) {
            if (prev && n - prev > 1) nav.appendChild(el('span', { class: 'v4-pager-gap', text: '…' }));
            nav.appendChild(navBtn(String(n), n, false, n === page));
            prev = n;
        });
        nav.appendChild(navBtn('下一页 ›', page + 1, page >= pages, false));
        controls.appendChild(nav);
        if (typeof o.onPage === 'function') {
            var jump = el('input', { class: 'v4-input v4-input--sm v4-pager-jump-input', type: 'number', min: '1', max: String(pages), placeholder: '页码', 'aria-label': '跳转页码' });
            var go = el('button', {
                type: 'button', class: 'v4-btn v4-btn--sm',
                onclick: function () {
                    var v = Number(jump.value);
                    if (v >= 1 && v <= pages && v !== page) o.onPage(v);
                }
            }, '跳转');
            controls.appendChild(el('div', { class: 'v4-pager-jump' }, [jump, go]));
        }
        root.appendChild(controls);
        return root;
    }

    /* ------------------------------------------------------------------ v3 试卷卡壳复用（M9） */

    /**
     * 用 v3 精品卷列表卡（__pbV3Papers.paperCardHtml）渲染卡片壳，操作区换成 v4 按钮。
     * 保留 v3 的标题/标签/元数据渲染与样式，只替换动作区（避免触发 v3 的 data-pg-* 委托）。
     */
    function pgCard(node, actions, chips, onOpen) {
        var host = el('div', { class: 'v4-pg-card-wrap' });
        var html = '';
        try {
            if (window.__pbV3Papers && typeof window.__pbV3Papers.paperCardHtml === 'function') {
                html = window.__pbV3Papers.paperCardHtml(node || {}, {});
            }
        } catch (e) { html = ''; }
        if (html) host.innerHTML = html;
        if (!host.firstElementChild) {
            host.innerHTML = '<article class="pg-card"><div class="pg-card-main"><div class="pg-card-title"></div><div class="pg-card-chips"></div><div class="pg-card-meta"></div></div><div class="pg-card-actions"></div></article>';
            var titleEl = host.querySelector('.pg-card-title');
            if (titleEl) titleEl.textContent = String((node && (node.name || node.id)) || '');
        }
        var card = host.firstElementChild;
        if (!card) return host;
        card.removeAttribute('data-pg-card');
        card.removeAttribute('draggable');
        var main = card.querySelector('.pg-card-main');
        if (main) {
            main.removeAttribute('data-pg-action');
            main.removeAttribute('data-pg-id');
            main.removeAttribute('role');
            if (onOpen) {
                main.style.cursor = 'pointer';
                main.addEventListener('click', function (event) {
                    if (event.target && event.target.closest && event.target.closest('button')) return;
                    onOpen();
                });
            }
        }
        var chipsBox = card.querySelector('.pg-card-chips');
        if (chipsBox && Array.isArray(chips)) {
            chips.forEach(function (item) {
                if (!item || !item.text) return;
                chipsBox.appendChild(el('span', { class: 'pg-chip' + (item.cls ? ' ' + item.cls : ''), text: item.text }));
            });
        }
        var actionsBox = card.querySelector('.pg-card-actions');
        if (actionsBox) {
            actionsBox.replaceChildren();
            (actions || []).forEach(function (btn) { if (btn) actionsBox.appendChild(btn); });
        }
        return card;
    }

    /* ------------------------------------------------------------------ 整页视图 */

    function currentView(hash) {
        var found = null;
        views.forEach(function (view) {
            if (found) return;
            if (hash === view.hash || hash.indexOf(view.hash + '/') === 0) found = view;
        });
        return found;
    }

    function roleAllowed(view) {
        if (!view.roles || view.roles.length === 0) return true;
        return Boolean(state.user && view.roles.indexOf(state.user.role) !== -1);
    }

    function closeView(resetHash) {
        if (state.view && state.view.overlay && state.view.overlay.parentNode) {
            state.view.overlay.parentNode.removeChild(state.view.overlay);
        }
        state.view = null;
        delete document.documentElement.dataset.pb4View;
        if (resetHash) {
            var back = state.returnHash || '#/home';
            state.returnHash = '';
            if (window.location.hash !== back) window.location.hash = back;
            return;
        }
        state.returnHash = '';
    }

    function openView(view) {
        var viewport = document.getElementById('viewport') || document.body;
        var previous = window.location.hash;
        if (!currentView(previous) && previous) state.returnHash = previous;
        closeView(false);
        var body = el('div', { class: 'v4-view-body' });
        var head = el('header', { class: 'v4-view-head' }, [
            el('button', {
                type: 'button', class: 'btn btn--ghost btn--sm v4-view-back',
                onclick: function () { closeView(true); }
            }, '← 返回'),
            el('h1', { class: 'v4-view-title', text: view.title || '' }),
            el('span', { class: 'v4-view-sub', text: view.subtitle || '' })
        ]);
        var section = el('section', { class: 'v4-view', id: 'v4-view', role: 'region', 'aria-label': view.title || '' }, [
            el('div', { class: 'v4-view-inner' }, [head, body])
        ]);
        viewport.appendChild(section);
        state.view = { overlay: section, hash: view.hash };
        document.documentElement.dataset.pb4View = view.hash;
        try {
            view.mount(body);
        } catch (error) {
            body.appendChild(el('p', { class: 'v4-text v4-text--error', text: '页面加载失败：' + (error && error.message ? error.message : error) }));
        }
        try { section.scrollTop = 0; viewport.scrollTop = 0; } catch (e) { /* ignore */ }
    }

    function onHashChange() {
        var hash = window.location.hash || '';
        // 学生：精品卷列表/旧我的试卷入口一律回首页（详情 #/papers/<id> 直通）
        if (state.user && state.user.role === 'student') {
            if (hash === '#/papers' || hash.indexOf('#/papers/f/') === 0 || hash === '#/my-papers' || hash === '#/bank') {
                window.location.hash = '#/home';
                return;
            }
        }
        var view = currentView(hash);
        if (!view) {
            if (state.view) closeView(false);
            applyGreeting();
            return;
        }
        if (!state.user) return;
        if (!roleAllowed(view)) {
            toast('当前账号无权访问该页面', 'error');
            var back = state.returnHash || '#/home';
            state.returnHash = '';
            window.location.hash = back;
            return;
        }
        if (state.view && state.view.hash === view.hash) return;
        openView(view);
    }

    function registerView(view) {
        views.push(view);
    }

    /* ------------------------------------------------------------------ 首页问候语 */

    function applyGreeting() {
        var user = state.user;
        if (!user) return;
        var heading = document.querySelector('.home-greeting h1');
        if (!heading) return;
        var span = heading.querySelector('#greeting');
        var name = String(user.displayName || user.username || '').trim();
        var suffix = 'Dagua';
        if (user.role === 'teacher') suffix = name + (name.slice(-2) === '老师' ? '' : '老师');
        else if (user.role === 'student') suffix = name + (name.slice(-2) === '同学' ? '' : '同学');
        heading.replaceChildren();
        if (span) heading.appendChild(span);
        heading.appendChild(document.createTextNode('，' + suffix + '。'));
    }

    /* ------------------------------------------------------------------ 左下角用户坞 */

    var MENU_ORDER = ['#/favorites', '#/corrections', '#/submissions', '#/my-students', '#/review', '#/papers-publish', '#/admin/users', '#/admin/system'];
    var ADMIN_HASHES = ['#/admin/users', '#/admin/system'];

    function removeDock() {
        var old = document.querySelector('.v4-dock');
        if (old && old.parentNode) old.parentNode.removeChild(old);
    }

    function buildDock() {
        removeDock();
        if (!state.user) return;
        var user = state.user;
        var roleLabel = (window.PB4Auth && window.PB4Auth.roleLabel(user.role)) || user.role || '';
        var display = String(user.displayName || user.username || '').trim();
        var initial = display ? display.slice(0, 1).toUpperCase() : '?';

        var menu = el('div', { class: 'v4-dock-menu', role: 'menu', hidden: true });
        menu.appendChild(el('div', { class: 'v4-dock-user' }, [
            el('span', { class: 'v4-dock-avatar', 'aria-hidden': 'true', text: initial }),
            el('div', { class: 'v4-dock-user-info' }, [
                el('div', { class: 'v4-dock-name', text: display || user.username }),
                el('div', { class: 'v4-dock-sub', text: '@' + (user.username || '') + ' · ' + roleLabel })
            ])
        ]));

        function menuItem(view) {
            return el('button', {
                type: 'button', class: 'v4-dock-item', role: 'menuitem',
                'data-v4-view': view.hash,
                onclick: function (event) {
                    event.stopPropagation();
                    closeDock();
                    if (!currentView(window.location.hash)) state.returnHash = window.location.hash || '#/home';
                    window.location.hash = view.hash;
                }
            }, view.launcherLabel || view.title);
        }

        var allowed = views.filter(function (v) { return v.showInLauncher !== false && roleAllowed(v); });
        allowed.sort(function (a, b) {
            var ia = MENU_ORDER.indexOf(a.hash);
            var ib = MENU_ORDER.indexOf(b.hash);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
        var collab = allowed.filter(function (v) { return ADMIN_HASHES.indexOf(v.hash) === -1; });
        var adminGroup = allowed.filter(function (v) { return ADMIN_HASHES.indexOf(v.hash) !== -1; });
        if (collab.length > 0) {
            menu.appendChild(el('div', { class: 'v4-dock-group', text: '协作' }));
            collab.forEach(function (v) { menu.appendChild(menuItem(v)); });
        }
        if (adminGroup.length > 0) {
            menu.appendChild(el('div', { class: 'v4-dock-group', text: '管理' }));
            adminGroup.forEach(function (v) { menu.appendChild(menuItem(v)); });
        }
        menu.appendChild(el('div', { class: 'v4-dock-sep' }));
        menu.appendChild(el('button', {
            type: 'button', class: 'v4-dock-item', role: 'menuitem',
            onclick: function (event) {
                event.stopPropagation();
                closeDock();
                if (window.PB4Auth && window.PB4Auth.openChangePassword) window.PB4Auth.openChangePassword();
            }
        }, '修改密码'));
        menu.appendChild(el('button', {
            type: 'button', class: 'v4-dock-item v4-dock-item--danger', role: 'menuitem',
            onclick: function (event) {
                event.stopPropagation();
                if (window.PB4Auth && window.PB4Auth.logout) window.PB4Auth.logout();
            }
        }, '退出登录'));

        var toggle = el('button', {
            type: 'button', class: 'v4-dock-toggle', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
            onclick: function (event) {
                event.stopPropagation();
                var open = menu.hidden;
                menu.hidden = !open;
                toggle.setAttribute('aria-expanded', String(open));
                toggle.classList.toggle('is-open', open);
            }
        }, [
            el('span', { class: 'v4-dock-avatar', 'aria-hidden': 'true', text: initial }),
            el('span', { class: 'v4-dock-toggle-name', text: display || user.username }),
            el('span', { class: 'v4-dock-toggle-role', text: roleLabel }),
            el('span', { class: 'v4-dock-caret', 'aria-hidden': 'true', text: '▾' })
        ]);

        function closeDock() {
            menu.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            toggle.classList.remove('is-open');
        }
        document.addEventListener('click', closeDock);
        document.addEventListener('keydown', function (event) { if (event.key === 'Escape') closeDock(); });

        var root = el('div', { class: 'v4-dock' }, [menu, toggle]);
        document.body.appendChild(root);
    }

    function bootUI() {
        var auth = window.PB4Auth;
        if (!auth || !auth.ready) return;
        auth.ready.then(function (user) {
            if (!user) return; // 纯 v3 模式（未登录时 gate 未 resolve，不会走到这里）
            state.user = user;
            document.documentElement.dataset.pb4Role = user.role;
            buildDock();
            applyGreeting();
            var initial = window.location.hash || '';
            if (user.role === 'student' && (initial === '' || initial === '#/' || initial === '#/my-papers')) {
                window.location.hash = '#/home';
                return;
            }
            onHashChange();
        });
    }

    window.addEventListener('hashchange', onHashChange);

    window.PB4UI = {
        API: API,
        state: state,
        el: el,
        esc: esc,
        api: api,
        apiRaw: apiRaw,
        errorMessage: errorMessage,
        toast: toast,
        modal: modal,
        confirm: confirmDialog,
        pager: pager,
        pgCard: pgCard,
        registerView: registerView,
        closePanel: closeView,
        closeView: closeView,
        applyGreeting: applyGreeting,
        renderDock: buildDock
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootUI);
    else bootUI();
})();
