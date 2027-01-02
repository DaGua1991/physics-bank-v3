/*
 * v4 登录 / 首次改密 / 账号菜单（M2 · CR-11）。
 * 由 index.html 末尾 defer 加载；未登录时整页接管，登录后把 CSRF 令牌注入所有同源写请求。
 * 不引入构建、不引第三方库；动态文本一律 textContent，不拼 HTML。
 */
(function () {
    'use strict';

    var API = '/physics-bank-v4';
    var state = { csrfToken: '', user: null, overlay: null, account: null };
    var ROLE_LABEL = { admin: '管理员', teacher: '教师', student: '学生' };

    // 注入 v4.css（index.html 只加了一行 script，样式由脚本自己挂）
    if (!document.querySelector('link[data-v4-css]')) {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = API + '/assets/v4.css';
        link.setAttribute('data-v4-css', '1');
        document.head.appendChild(link);
    }

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                if (key === 'class') node.className = attrs[key];
                else if (key.indexOf('on') === 0 && typeof attrs[key] === 'function') node.addEventListener(key.slice(2), attrs[key]);
                else node.setAttribute(key, attrs[key]);
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function fetchJson(path, options) {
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
                return { status: res.status, ok: res.ok, json: json };
            });
        });
    }

    // —— 包装 window.fetch：给同源写请求自动加 X-CSRF-Token；401 时弹回登录层 ——
    var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
    if (nativeFetch) {
        window.fetch = function wrappedFetch(input, init) {
            var nextInit = init;
            try {
                var url = typeof input === 'string' ? input : (input && input.url) || '';
                var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
                var sameOrigin = url.indexOf('/') === 0 || url.indexOf(window.location.origin) === 0;
                var needCsrf = sameOrigin && method !== 'GET' && method !== 'HEAD' && state.csrfToken;
                // M4：学生在原生试卷详情页（#/papers/<id>）时附带按卷上下文头，服务端据此套用该卷的答案覆盖
                var paperId = '';
                if (sameOrigin && state.user && state.user.role === 'student') {
                    var match = /^#\/papers\/([^/?#]+)/.exec(window.location.hash || '');
                    if (match) { try { paperId = decodeURIComponent(match[1]); } catch (e2) { paperId = ''; } }
                }
                if (needCsrf || paperId) {
                    var headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
                    if (needCsrf && !headers.has('X-CSRF-Token')) headers.set('X-CSRF-Token', state.csrfToken);
                    if (paperId && !headers.has('X-PB4-Paper')) headers.set('X-PB4-Paper', paperId);
                    nextInit = Object.assign({}, init || {}, { headers: headers });
                }
            } catch (e) { /* 保底按原样发 */ }
            return nativeFetch(input, nextInit).then(function (res) {
                try {
                    var target = typeof input === 'string' ? input : (input && input.url) || '';
                    if (res.status === 401 && target.indexOf('/auth/login') === -1) showLogin();
                } catch (e) { /* ignore */ }
                return res;
            });
        };
    }

    function clearOverlay() {
        if (state.overlay && state.overlay.parentNode) state.overlay.parentNode.removeChild(state.overlay);
        state.overlay = null;
    }

    function removeAccount() {
        if (state.account && state.account.parentNode) state.account.parentNode.removeChild(state.account);
        state.account = null;
    }

    function mountOverlay(card) {
        clearOverlay();
        var overlay = el('div', { class: 'v4-auth-overlay', role: 'dialog', 'aria-modal': 'true' });
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        state.overlay = overlay;
    }

    /** 登录表单。 */
    function showLogin(message) {
        removeAccount();
        var card = el('div', { class: 'v4-auth-card' });
        card.appendChild(el('h2', { class: 'v4-auth-title' }, '物理题库 v4'));
        card.appendChild(el('p', { class: 'v4-auth-sub' }, '请使用管理员分配的账号登录'));
        var err = el('div', { class: 'v4-auth-error', role: 'alert' }, message || '');

        var userInput = el('input', { type: 'text', autocomplete: 'username', name: 'username', placeholder: '用户名', required: 'required' });
        var passInput = el('input', { type: 'password', autocomplete: 'current-password', name: 'password', placeholder: '密码', required: 'required' });
        var userField = el('label', { class: 'v4-auth-field' }, '用户名');
        userField.appendChild(userInput);
        var passField = el('label', { class: 'v4-auth-field' }, '密码');
        passField.appendChild(passInput);

        var submit = el('button', { type: 'submit', class: 'v4-auth-submit' }, '登录');
        var form = el('form', { novalidate: 'novalidate' });
        form.appendChild(userField);
        form.appendChild(passField);
        form.appendChild(err);
        form.appendChild(submit);
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            var username = userInput.value.trim();
            var password = passInput.value;
            if (!username || !password) { err.textContent = '请填写用户名与密码'; return; }
            submit.disabled = true;
            submit.textContent = '登录中…';
            fetchJson('/auth/login', { method: 'POST', body: { username: username, password: password } }).then(function (res) {
                submit.disabled = false;
                submit.textContent = '登录';
                if (!res.ok || !res.json || res.json.ok !== true) {
                    var info = res.json && res.json.error ? res.json.error : null;
                    err.textContent = info ? info.message : '登录失败（' + res.status + '）';
                    return;
                }
                var data = res.json.data || {};
                state.csrfToken = data.csrfToken || '';
                state.user = data.user || null;
                if (data.mustChangePassword) {
                    showChangePassword({ oldPassword: password, firstTime: true });
                    return;
                }
                window.location.reload();
            }).catch(function () {
                submit.disabled = false;
                submit.textContent = '登录';
                err.textContent = '网络异常，请稍后重试';
            });
        });
        card.appendChild(form);
        mountOverlay(card);
        setTimeout(function () { userInput.focus(); }, 30);
    }

    /** 改密表单（首次改密 / 菜单里改密通用）。 */
    function showChangePassword(options) {
        var opts = options || {};
        removeAccount();
        var card = el('div', { class: 'v4-auth-card' });
        card.appendChild(el('h2', { class: 'v4-auth-title' }, opts.firstTime ? '首次登录：请修改初始密码' : '修改密码'));
        card.appendChild(el('p', { class: 'v4-auth-sub' }, '密码至少 10 位，需同时包含字母与数字；不得与旧密码相同'));
        var err = el('div', { class: 'v4-auth-error', role: 'alert' });

        function field(labelText, type, placeholder) {
            var input = el('input', { type: type, autocomplete: type === 'password' ? 'new-password' : 'off', placeholder: placeholder });
            var wrap = el('label', { class: 'v4-auth-field' }, labelText);
            wrap.appendChild(input);
            return { wrap: wrap, input: input };
        }
        var oldField = field('原密码', 'password', '当前密码（首次改密时即初始口令）');
        var newField = field('新密码', 'password', '至少 10 位，含字母与数字');
        var confirmField = field('确认新密码', 'password', '再输一遍新密码');
        if (opts.oldPassword) oldField.input.value = opts.oldPassword;

        var submit = el('button', { type: 'submit', class: 'v4-auth-submit' }, opts.firstTime ? '修改并进入题库' : '确认修改');
        var form = el('form', { novalidate: 'novalidate' });
        form.appendChild(oldField.wrap);
        form.appendChild(newField.wrap);
        form.appendChild(confirmField.wrap);
        form.appendChild(err);
        form.appendChild(submit);
        if (!opts.firstTime) {
            var cancel = el('button', { type: 'button', class: 'v4-auth-submit', style: 'margin-top:8px;background:transparent;color:var(--text-2);border-color:var(--line)' }, '取消');
            cancel.addEventListener('click', function () { clearOverlay(); mountAccount(); });
            form.appendChild(cancel);
        }
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            var oldPassword = oldField.input.value;
            var newPassword = newField.input.value;
            if (!oldPassword) { err.textContent = '请填写原密码'; return; }
            if (newPassword.length < 10 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
                err.textContent = '新密码至少 10 位，且需同时包含字母与数字';
                return;
            }
            if (newPassword !== confirmField.input.value) { err.textContent = '两次输入的新密码不一致'; return; }
            if (newPassword === oldPassword) { err.textContent = '新密码不得与旧密码相同'; return; }
            submit.disabled = true;
            submit.textContent = '提交中…';
            fetchJson('/auth/change-password', { method: 'POST', body: { oldPassword: oldPassword, newPassword: newPassword } }).then(function (res) {
                submit.disabled = false;
                submit.textContent = opts.firstTime ? '修改并进入题库' : '确认修改';
                if (!res.ok || !res.json || res.json.ok !== true) {
                    var info = res.json && res.json.error ? res.json.error : null;
                    err.textContent = info ? info.message : '修改失败（' + res.status + '）';
                    return;
                }
                var data = res.json.data || {};
                state.csrfToken = data.csrfToken || state.csrfToken;
                clearOverlay();
                window.location.reload();
            }).catch(function () {
                submit.disabled = false;
                err.textContent = '网络异常，请稍后重试';
            });
        });
        card.appendChild(form);
        mountOverlay(card);
        setTimeout(function () { (opts.oldPassword ? newField.input : oldField.input).focus(); }, 30);
    }

    function mountAccount() {
        if (!state.user || state.account) return;
        var roleLabel = ROLE_LABEL[state.user.role] || state.user.role;
        var root = el('div', { class: 'v4-account' });
        var menu = el('div', { class: 'v4-account-menu', role: 'menu' });
        var toggle = el('button', { type: 'button', class: 'v4-account-toggle', 'aria-haspopup': 'true' }, (state.user.displayName || state.user.username) + ' · ' + roleLabel);
        var changeBtn = el('button', { type: 'button', role: 'menuitem' }, '修改密码');
        changeBtn.addEventListener('click', function () { menu.classList.remove('v4-open'); showChangePassword({}); });
        var logoutBtn = el('button', { type: 'button', role: 'menuitem' }, '退出登录');
        logoutBtn.addEventListener('click', function () {
            menu.classList.remove('v4-open');
            fetchJson('/auth/logout', { method: 'POST' }).then(function () {
                state.user = null;
                state.csrfToken = '';
                removeAccount();
                showLogin('');
            }).catch(function () {
                state.user = null;
                removeAccount();
                showLogin('退出失败，请刷新页面重试');
            });
        });
        menu.appendChild(changeBtn);
        menu.appendChild(logoutBtn);
        toggle.addEventListener('click', function (event) {
            event.stopPropagation();
            menu.classList.toggle('v4-open');
        });
        document.addEventListener('click', function () { menu.classList.remove('v4-open'); });
        root.appendChild(toggle);
        root.appendChild(menu);
        document.body.appendChild(root);
        state.account = root;
    }

    function boot() {
        if (!nativeFetch) return;
        fetchJson('/auth/me').then(function (res) {
            if (res.status === 200 && res.json && res.json.ok === true) {
                var data = res.json.data || {};
                state.user = data.user || null;
                state.csrfToken = data.csrfToken || '';
                mountAccount();
                if (data.mustChangePassword) showChangePassword({ firstTime: true, oldPassword: '' });
                return;
            }
            if (res.status === 404) return; // v4 未挂载（纯 v3 模式）：不弹登录
            showLogin('');
        }).catch(function () {
            showLogin('无法连接服务，请确认题库服务已启动');
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
