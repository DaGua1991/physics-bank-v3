/*
 * v4 登录舞台 / 启动门 / 首改密 / 账号服务（M7 · 前端融合）。
 * 由 index.html 末尾 defer 加载：
 *   - 顶层同步挂 window.__PB4_GATE__（app.js init() 等待它：未登录挂起，登录后放行）
 *   - 未登录时渲染「登录舞台」：左侧题库总量 + 精品卷两卡并排，右侧登录卡；
 *     登录/首改密成功原地过渡（不刷新）→ 顶栏滑出、首页进入
 *   - 纯 v3 模式（/auth/me 404）：立即放行，不显示任何舞台元素
 *   - 暴露 window.PB4Auth：user()/csrfToken()/ready/openChangePassword()/logout()
 * 不引入构建、不引第三方库；动态文本一律 textContent。
 */
(function () {
    'use strict';

    var API = '/physics-bank-v4';
    var ROLE_LABEL = { admin: '管理员', teacher: '教师', student: '学生' };

    // 注入 v4.css（index.html 只加了一行 script，样式由脚本自己挂）
    if (!document.querySelector('link[data-v4-css]')) {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = API + '/assets/v4.css';
        link.setAttribute('data-v4-css', '1');
        document.head.appendChild(link);
    }

    // —— 启动门（顶层同步挂载，早于 DOMContentLoaded 的 app init）——
    var gate = (function () {
        var resolveFn = null;
        var promise = new Promise(function (resolve) { resolveFn = resolve; });
        return {
            promise: promise,
            done: false,
            resolve: function (value) {
                if (gate.done) return;
                gate.done = true;
                if (resolveFn) resolveFn(value);
            }
        };
    })();
    window.__PB4_GATE__ = { ready: gate.promise };

    var state = { csrfToken: '', user: null, pendingUser: null, stage: null, slot: null, epoch: 0 };
    var nativeFetch = window.fetch ? window.fetch.bind(window) : null;

    function el(tag, attrs, children) {
        var node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                var value = attrs[key];
                if (value === undefined || value === null || value === false) return;
                if (key === 'class') node.className = value;
                else if (key === 'text') node.textContent = String(value);
                else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2), value);
                else if (value === true) node.setAttribute(key, '');
                else node.setAttribute(key, String(value));
            });
        }
        if (children !== undefined && children !== null) {
            (Array.isArray(children) ? children : [children]).forEach(function (child) {
                if (child === null || child === undefined) return;
                node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
            });
        }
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

    // —— 包装 window.fetch：给同源写请求自动加 X-CSRF-Token；学生试卷详情带按卷头；401 回登录舞台 ——
    if (nativeFetch) {
        window.fetch = function wrappedFetch(input, init) {
            var nextInit = init;
            var epochAt = state.epoch; // 登录前发出的请求 401 不得反杀刚登录的会话（竞态）
            try {
                var url = typeof input === 'string' ? input : (input && input.url) || '';
                var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
                var sameOrigin = url.indexOf('/') === 0 || url.indexOf(window.location.origin) === 0;
                var needCsrf = sameOrigin && method !== 'GET' && method !== 'HEAD' && state.csrfToken;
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
                    if (res.status === 401 && target.indexOf('/auth/login') === -1 && state.user && epochAt === state.epoch) {
                        // 会话过期：回到登录舞台（登录成功后会整页刷新恢复 v3 状态）
                        state.user = null;
                        state.csrfToken = '';
                        delete document.documentElement.dataset.pb4Role;
                        showStage('登录已过期，请重新登录');
                    }
                } catch (e) { /* ignore */ }
                return res;
            });
        };
    }

    function dispatchAuthed(user) {
        try { window.dispatchEvent(new CustomEvent('pb4:authed', { detail: { user: user } })); } catch (e) { /* ignore */ }
    }

    function removeStage() {
        if (state.stage) {
            var node = state.stage;
            node.classList.add('is-leaving');
            setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 280);
        }
        state.stage = null;
        state.slot = null;
        delete document.documentElement.dataset.pb4Stage;
    }

    function playEnter() {
        var root = document.documentElement;
        root.classList.add('pb4-entering');
        setTimeout(function () { root.classList.remove('pb4-entering'); }, 760);
    }

    function applyAuthed(user, animate) {
        state.user = user;
        state.epoch += 1;
        document.documentElement.dataset.pb4Role = (user && user.role) || '';
        if (animate) {
            removeStage();
            playEnter();
        }
        if (!gate.done) {
            gate.resolve(user || null);
            dispatchAuthed(user || null);
        }
    }

    function completeLogin(user) {
        if (!gate.done) {
            applyAuthed(user, true);
            return;
        }
        // 会话过期后重新登录：整页刷新，让 v3 状态干净重建
        state.user = user;
        document.documentElement.dataset.pb4Role = (user && user.role) || '';
        window.location.reload();
    }

    // ———————————————————————— 登录舞台 ————————————————————————

    function fillLanding(data) {
        var total = document.getElementById('v4-landing-total');
        var papers = document.getElementById('v4-landing-papers');
        var pq = document.getElementById('v4-landing-paper-questions');
        function text(value) { return typeof value === 'number' ? value.toLocaleString('zh-CN') : '—'; }
        if (total) total.textContent = text(data ? data.totalQuestions : null);
        if (papers) papers.textContent = text(data ? data.totalPapers : null);
        if (pq) pq.textContent = text(data ? data.paperQuestions : null);
    }

    function loadLanding() {
        fetchJson('/public/landing').then(function (res) {
            if (res.ok && res.json && res.json.ok) fillLanding(res.json.data || {});
            else fillLanding(null);
        }).catch(function () { fillLanding(null); });
    }

    function buildStage() {
        var cards = el('div', { class: 'v4-stage-cards' }, [
            el('article', { class: 'v4-stage-card' }, [
                el('div', { class: 'v4-stage-card-head' }, [
                    el('span', { class: 'v4-stage-card-label', text: '题库总量' }),
                    el('span', { class: 'v4-stage-card-icon', text: '题' })
                ]),
                el('div', { class: 'v4-stage-card-value' }, [
                    el('span', { id: 'v4-landing-total', text: '—' }),
                    el('small', { text: ' 题' })
                ]),
                el('div', { class: 'v4-stage-card-foot', text: '本地题库 · 登录后进入完整题库' })
            ]),
            el('article', { class: 'v4-stage-card' }, [
                el('div', { class: 'v4-stage-card-head' }, [
                    el('span', { class: 'v4-stage-card-label', text: '精品卷' }),
                    el('span', { class: 'v4-stage-card-icon', text: '卷' })
                ]),
                el('div', { class: 'v4-stage-card-value' }, [
                    el('span', { id: 'v4-landing-papers', text: '—' }),
                    el('small', { text: ' 卷' })
                ]),
                el('div', { class: 'v4-stage-card-foot' }, [
                    el('span', { text: '含题 ' }),
                    el('b', { id: 'v4-landing-paper-questions', text: '—' }),
                    el('span', { text: ' 题' })
                ])
            ])
        ]);
        var left = el('div', { class: 'v4-stage-left' }, [
            el('div', { class: 'v4-stage-brand' }, [
                el('span', { class: 'brand-mark', text: '物' }),
                el('div', { class: 'v4-stage-brand-text' }, [
                    el('strong', { text: '物理题库' }),
                    el('small', { text: 'DaGua Physics · 题库与组卷' })
                ])
            ]),
            cards,
            el('p', { class: 'v4-stage-tip', text: '请使用管理员分配的账号登录。教师可组卷、下载与发布；学生可查看已发布试卷并在线学习。' })
        ]);
        var slot = el('div', { class: 'v4-stage-right', id: 'v4-stage-slot' });
        var inner = el('div', { class: 'v4-stage-inner' }, [left, slot]);
        var host = el('div', { class: 'v4-login-stage', id: 'v4-login-stage', role: 'dialog', 'aria-modal': 'true', 'aria-label': '登录' }, [
            inner,
            el('footer', { class: 'v4-stage-foot', text: '© 2026 DaGua Physics · 仅限授权账号使用' })
        ]);
        document.body.appendChild(host);
        state.stage = host;
        state.slot = slot;
    }

    function showStage(message) {
        if (!document.body) return;
        try { document.documentElement.classList.remove('pb4-entering'); } catch (e) { /* ignore */ }
        document.documentElement.dataset.pb4Stage = 'login';
        if (!state.stage) {
            buildStage();
            loadLanding();
        }
        renderLoginCard(message || '');
        var input = state.slot ? state.slot.querySelector('input[name="username"]') : null;
        // 仅在用户尚未聚焦任意控件时才自动聚焦，避免抢焦点
        if (input) setTimeout(function () { if (!document.activeElement || document.activeElement === document.body) input.focus(); }, 30);
    }

    function renderLoginCard(message) {
        var slot = state.slot;
        if (!slot) return;
        slot.replaceChildren();
        var err = el('div', { class: 'v4-auth-error', role: 'alert', text: message || '' });
        var userInput = el('input', { type: 'text', autocomplete: 'username', name: 'username', placeholder: '用户名', required: 'required' });
        var passInput = el('input', { type: 'password', autocomplete: 'current-password', name: 'password', placeholder: '密码', required: 'required' });
        var userField = el('label', { class: 'v4-auth-field' }, ['用户名', userInput]);
        var passField = el('label', { class: 'v4-auth-field' }, ['密码', passInput]);
        var submit = el('button', { type: 'submit', class: 'v4-auth-submit', text: '登录' });
        var form = el('form', { novalidate: 'novalidate' }, [userField, passField, err, submit]);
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
                state.pendingUser = data.user || null;
                if (data.mustChangePassword) {
                    renderChangeCard({ oldPassword: password, firstTime: true });
                    return;
                }
                completeLogin(data.user);
            }).catch(function () {
                submit.disabled = false;
                submit.textContent = '登录';
                err.textContent = '网络异常，请稍后重试';
            });
        });
        var card = el('div', { class: 'v4-auth-card v4-stage-login-card' }, [
            el('h2', { class: 'v4-auth-title', text: '登录' }),
            el('p', { class: 'v4-auth-sub', text: '使用管理员分配的账号进入题库' }),
            form
        ]);
        slot.appendChild(card);
    }

    function renderChangeCard(options) {
        var opts = options || {};
        var slot = state.slot;
        if (!slot) return;
        slot.replaceChildren();
        var err = el('div', { class: 'v4-auth-error', role: 'alert' });
        function field(labelText, type, placeholder) {
            var input = el('input', { type: type, autocomplete: type === 'password' ? 'new-password' : 'off', placeholder: placeholder });
            var wrap = el('label', { class: 'v4-auth-field' }, [labelText, input]);
            return { wrap: wrap, input: input };
        }
        var oldField = field('原密码', 'password', '当前密码（首次改密时即初始口令）');
        var newField = field('新密码', 'password', '至少 10 位，含字母与数字');
        var confirmField = field('确认新密码', 'password', '再输一遍新密码');
        if (opts.oldPassword) oldField.input.value = opts.oldPassword;
        var submit = el('button', { type: 'submit', class: 'v4-auth-submit', text: '修改并进入题库' });
        var form = el('form', { novalidate: 'novalidate' }, [oldField.wrap, newField.wrap, confirmField.wrap, err, submit]);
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
                submit.textContent = '修改并进入题库';
                if (!res.ok || !res.json || res.json.ok !== true) {
                    var info = res.json && res.json.error ? res.json.error : null;
                    err.textContent = info ? info.message : '修改失败（' + res.status + '）';
                    return;
                }
                var data = res.json.data || {};
                state.csrfToken = data.csrfToken || state.csrfToken;
                completeLogin(state.pendingUser);
            }).catch(function () {
                submit.disabled = false;
                submit.textContent = '修改并进入题库';
                err.textContent = '网络异常，请稍后重试';
            });
        });
        var card = el('div', { class: 'v4-auth-card v4-stage-login-card' }, [
            el('h2', { class: 'v4-auth-title', text: opts.firstTime ? '首次登录：请修改初始密码' : '修改密码' }),
            el('p', { class: 'v4-auth-sub', text: '密码至少 10 位，需同时包含字母与数字；不得与旧密码相同' }),
            form
        ]);
        slot.appendChild(card);
        setTimeout(function () {
            if (!document.activeElement || document.activeElement === document.body) (opts.oldPassword ? newField.input : oldField.input).focus();
        }, 30);
    }

    // ———————————————————————— 登录后：改密弹窗 / 退出 ————————————————————————

    function openChangePassword() {
        var UI = window.PB4UI;
        if (!UI || !UI.modal) return;
        var oldInput = el('input', { class: 'v4-input', type: 'password', autocomplete: 'current-password', placeholder: '当前密码' });
        var newInput = el('input', { class: 'v4-input', type: 'password', autocomplete: 'new-password', placeholder: '至少 10 位，含字母与数字' });
        var confirmInput = el('input', { class: 'v4-input', type: 'password', autocomplete: 'new-password', placeholder: '再输一遍新密码' });
        var row = function (label, input) {
            return el('div', { class: 'v4-field' }, [el('span', { class: 'v4-field-label', text: label }), input]);
        };
        UI.modal({
            title: '修改密码',
            content: [
                row('原密码', oldInput),
                row('新密码', newInput),
                row('确认新密码', confirmInput),
                el('p', { class: 'v4-hint', text: '密码至少 10 位，需同时包含字母与数字；不得与旧密码相同' })
            ],
            actions: [
                { label: '取消', onClick: function (close) { close(); } },
                {
                    label: '确认修改', primary: true,
                    onClick: function (close, button) {
                        var oldPassword = oldInput.value;
                        var newPassword = newInput.value;
                        if (!oldPassword) { UI.toast('请填写原密码', 'error'); return; }
                        if (newPassword.length < 10 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) { UI.toast('新密码至少 10 位，且需同时包含字母与数字', 'error'); return; }
                        if (newPassword !== confirmInput.value) { UI.toast('两次输入的新密码不一致', 'error'); return; }
                        if (newPassword === oldPassword) { UI.toast('新密码不得与旧密码相同', 'error'); return; }
                        button.disabled = true;
                        fetchJson('/auth/change-password', { method: 'POST', body: { oldPassword: oldPassword, newPassword: newPassword } }).then(function (res) {
                            button.disabled = false;
                            if (!res.ok || !res.json || res.json.ok !== true) {
                                var info = res.json && res.json.error ? res.json.error : null;
                                UI.toast(info ? info.message : '修改失败（' + res.status + '）', 'error');
                                return;
                            }
                            state.csrfToken = (res.json.data && res.json.data.csrfToken) || state.csrfToken;
                            UI.toast('密码已修改', 'success');
                            close();
                        }).catch(function () { button.disabled = false; UI.toast('网络异常，请稍后重试', 'error'); });
                    }
                }
            ]
        });
        setTimeout(function () { oldInput.focus(); }, 30);
    }

    function logout() {
        fetchJson('/auth/logout', { method: 'POST' }).then(function () {
            state.user = null;
            state.csrfToken = '';
            delete document.documentElement.dataset.pb4Role;
            window.location.reload();
        }).catch(function () {
            state.user = null;
            state.csrfToken = '';
            delete document.documentElement.dataset.pb4Role;
            window.location.reload();
        });
    }

    // ———————————————————————— 启动 ————————————————————————

    function boot() {
        if (!nativeFetch) { gate.resolve(null); return; }
        fetchJson('/auth/me').then(function (res) {
            if (res.status === 404) { gate.resolve(null); return; } // 纯 v3 模式：不打扰
            if (res.status === 200 && res.json && res.json.ok === true) {
                var data = res.json.data || {};
                state.user = data.user || null;
                state.pendingUser = state.user;
                state.epoch += 1;
                state.csrfToken = data.csrfToken || '';
                document.documentElement.dataset.pb4Role = (state.user && state.user.role) || '';
                if (data.mustChangePassword) {
                    showStage('');
                    renderChangeCard({ firstTime: true, oldPassword: '' });
                    return;
                }
                if (!gate.done) {
                    gate.resolve(state.user);
                    dispatchAuthed(state.user);
                }
                return;
            }
            showStage('');
        }).catch(function () {
            showStage('无法连接服务，请确认题库服务已启动');
        });
    }

    window.PB4Auth = {
        user: function () { return state.user; },
        csrfToken: function () { return state.csrfToken; },
        ready: gate.promise,
        openChangePassword: openChangePassword,
        logout: logout,
        roleLabel: function (role) { return ROLE_LABEL[role] || role || ''; }
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
