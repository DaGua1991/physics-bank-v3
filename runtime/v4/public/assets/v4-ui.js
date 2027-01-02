/*
 * v4 协作面板公共壳（M3 · CR-14）：
 *   - 统一请求（走 v4-auth 包装过的 fetch：自动 CSRF / 401 弹登录）
 *   - el/esc、toast、modal、confirm
 *   - 视图注册 + hash 路由（#/review、#/submissions、#/corrections、#/favorites、#/admin/users）
 *   - 左下角「协作」入口（按角色显示）+ 把角色写到 <html data-pb4-role>
 * 不引第三方库、不打包；所有用户文本用 textContent / esc 转义。
 */
(function () {
    'use strict';

    var API = '/physics-bank-v4';
    var views = [];
    var state = {
        user: null,
        capabilities: [],
        overlay: null,
        returnHash: '',
        refreshing: false
    };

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

    /** 走 /physics-bank-v4 前缀的 JSON 请求。 */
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

    /** 访问 v3 既有接口（同源），用于模型列表等。 */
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

    /** 弹窗：{ title, content(节点), actions:[{label, primary, danger, onClick(close)}], wide } */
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
        function onKey(event) {
            if (event.key === 'Escape') close();
        }
        (opts.actions || []).forEach(function (action) {
            var button = el('button', {
                type: 'button',
                class: 'v4-btn' + (action.primary ? ' v4-btn--primary' : '') + (action.danger ? ' v4-btn--danger' : ''),
                onclick: function () {
                    if (action.onClick) action.onClick(close, button);
                }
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
                    {
                        label: opts.okLabel || '确定', primary: !opts.danger, danger: opts.danger === true,
                        onClick: function (close) { settled = true; close(); resolve(true); }
                    }
                ]
            });
            // 点遮罩/×/Esc 关闭未点按钮 → 视为取消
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

    function closePanel(resetHash) {
        if (state.overlay && state.overlay.parentNode) state.overlay.parentNode.removeChild(state.overlay);
        state.overlay = null;
        document.documentElement.classList.remove('v4-panel-open');
        if (resetHash) {
            var back = state.returnHash || '#/home';
            state.returnHash = '';
            if (window.location.hash !== back) window.location.hash = back;
            return;
        }
        state.returnHash = '';
    }

    function openView(view) {
        var previous = window.location.hash;
        if (!currentView(previous) && previous) state.returnHash = previous;
        closePanel(false);
        var container = el('div', { class: 'v4-panel-body' });
        var header = el('div', { class: 'v4-panel-head' }, [
            el('h2', { class: 'v4-panel-title', text: view.title }),
            el('button', {
                type: 'button', class: 'v4-icon-btn', title: '关闭面板（返回）', 'aria-label': '关闭面板',
                onclick: function () { closePanel(true); }
            }, '×')
        ]);
        var panel = el('div', { class: 'v4-panel', role: 'dialog', 'aria-modal': 'true' }, [header, container]);
        var overlay = el('div', { class: 'v4-panel-overlay' });
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        state.overlay = overlay;
        document.documentElement.classList.add('v4-panel-open');
        try {
            view.mount(container);
        } catch (error) {
            container.appendChild(el('p', { class: 'v4-text v4-text--error', text: '面板加载失败：' + (error && error.message ? error.message : error) }));
        }
    }

    function onHashChange() {
        var hash = window.location.hash || '';
        // M5：学生对原生精品卷列表（#/papers）重定向到「我的试卷」；#/papers/<id> 详情直通
        if (state.user && state.user.role === 'student' && hash === '#/papers') {
            window.location.hash = '#/my-papers';
            return;
        }
        var view = currentView(hash);
        if (!view) {
            if (state.overlay) closePanel(false);
            return;
        }
        if (!state.user) return; // 等 auth 就绪后再处理
        if (!roleAllowed(view)) {
            toast('当前账号无权访问该面板', 'error');
            var back = state.returnHash || '#/home';
            state.returnHash = '';
            window.location.hash = back;
            return;
        }
        openView(view);
    }

    function registerView(view) {
        views.push(view);
    }

    function refreshLauncher() {
        var old = document.querySelector('.v4-launcher');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        if (!state.user) return;
        var items = views.filter(function (view) { return view.showInLauncher !== false && roleAllowed(view); });
        if (items.length === 0) return;
        var menu = el('div', { class: 'v4-launcher-menu' });
        items.forEach(function (view) {
            menu.appendChild(el('button', {
                type: 'button', class: 'v4-launcher-item', 'data-v4-view': view.hash,
                onclick: function (event) {
                    event.stopPropagation();
                    menu.classList.remove('v4-open');
                    if (!currentView(window.location.hash)) state.returnHash = window.location.hash || '#/home';
                    window.location.hash = view.hash;
                }
            }, view.launcherLabel || view.title));
        });
        var toggle = el('button', {
            type: 'button', class: 'v4-launcher-toggle', 'aria-haspopup': 'true', title: '协作面板',
            onclick: function (event) { event.stopPropagation(); menu.classList.toggle('v4-open'); }
        }, '协作');
        document.addEventListener('click', function () { menu.classList.remove('v4-open'); });
        var root = el('div', { class: 'v4-launcher' }, [menu, toggle]);
        document.body.appendChild(root);
    }

    function bootAuth() {
        api('/auth/me').then(function (res) {
            if (res.status === 200 && res.json && res.json.ok === true) {
                var data = res.json.data || {};
                state.user = data.user || null;
                state.capabilities = data.capabilities || [];
                document.documentElement.dataset.pb4Role = state.user ? state.user.role : '';
                refreshLauncher();
                // M5：学生首次落地「我的试卷」（仅在初始 hash 为空/首页时改一次；其后关闭面板回首页不再弹回）
                var initialHash = window.location.hash || '';
                if (state.user && state.user.role === 'student' && (initialHash === '' || initialHash === '#/' || initialHash === '#/home')) {
                    window.location.hash = '#/my-papers';
                    return;
                }
                onHashChange();
                return;
            }
            if (res.status === 404) return; // v4 未挂载（纯 v3 模式）：本模块不打扰
        }).catch(function () { /* 网络异常留给 v4-auth 提示 */ });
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
        registerView: registerView,
        closePanel: closePanel
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootAuth);
    else bootAuth();
})();
