/*
 * 我的面板（M3）：我的投稿（教师上传 PDF/截图 + 列表/撤回）、我的纠错（列表 + 新建）、我的收藏
 * 以及题卡「纠错」按钮的全局点击委托 + 纠错对话框（管理员隐藏按钮、直接编辑题目）。
 */
(function () {
    'use strict';
    var UI = window.PB4UI;
    if (!UI) return;
    var el = UI.el;
    var api = UI.api;
    var toast = UI.toast;

    /* ------------------------------------------------------------------ 收藏状态（题卡星标同步） */
    var favSet = null;

    function applyFavButtons() {
        document.querySelectorAll('[data-fav-toggle]').forEach(function (btn) {
            var id = btn.getAttribute('data-fav-toggle') || '';
            var active = Boolean(favSet && favSet.has(id));
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.textContent = active ? '★ 已收藏' : '☆ 收藏';
            btn.title = active ? '取消收藏' : '收藏这道题（收藏后可在左下角菜单 → 我的收藏 查看）';
        });
    }

    function ensureFavs() {
        return api('/me/favorites?idsOnly=1').then(function (res) {
            if (res.ok && res.json && res.json.ok === true && res.json.data && Array.isArray(res.json.data.ids)) {
                favSet = new Set(res.json.data.ids);
                applyFavButtons();
            }
            return favSet;
        }).catch(function () { return favSet; });
    }

    function toggleFav(qid) {
        if (!qid) return;
        if (!favSet) favSet = new Set();
        var active = favSet.has(qid);
        var req = active
            ? api('/me/favorites/' + encodeURIComponent(qid), { method: 'DELETE' })
            : api('/me/favorites/' + encodeURIComponent(qid), { method: 'PUT' });
        req.then(function (res) {
            if (!res.ok) { toast(UI.errorMessage(res, '收藏操作失败'), 'error'); return; }
            if (active) favSet.delete(qid); else favSet.add(qid);
            applyFavButtons();
            try { document.dispatchEvent(new CustomEvent('pb4:favorites-changed', { detail: { qid: qid, active: !active } })); } catch (e) { /* ignore */ }
            toast(active ? ('已取消收藏 ' + qid) : ('已收藏 ' + qid + '（可在左下角菜单 → 我的收藏 查看）'), 'success');
        }).catch(function () { toast('网络异常，请稍后重试', 'error'); });
    }

    window.PB4Favs = {
        has: function (id) { return Boolean(favSet && favSet.has(id)); },
        refresh: ensureFavs,
        toggle: toggleFav
    };
    if (window.PB4Auth && window.PB4Auth.ready) {
        window.PB4Auth.ready.then(function (user) { if (user) ensureFavs(); });
    }

    var STATUS_LABEL = {
        pending: '待处理', processed: '已入库', rejected: '已驳回', withdrawn: '已撤回',
        open: '待处理', resolved: '已处理'
    };
    var MAX_FILES = 10;
    var MAX_FILE_BYTES = 20 * 1024 * 1024;
    var MAX_TOTAL_BYTES = 60 * 1024 * 1024;
    var ALLOWED_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'webp'];

    function fmtTime(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleString('zh-CN', { hour12: false });
    }

    function fmtSize(bytes) {
        var n = Number(bytes) || 0;
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    function badge(status) {
        return el('span', { class: 'v4-badge v4-badge--' + status }, STATUS_LABEL[status] || status);
    }

    function readFileAsDataUrl(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(String(reader.result || '')); };
            reader.onerror = function () { reject(new Error('读取文件失败：' + file.name)); };
            reader.readAsDataURL(file);
        });
    }

    /* ------------------------------------------------------------------ 我的投稿（教师） */

    UI.registerView({
        hash: '#/submissions',
        title: '我的投稿',
        launcherLabel: '我的投稿',
        roles: ['teacher'],
        mount: function (container) {
            var page = 1;
            var status = '';
            var selectedFiles = [];

            var fileInput = el('input', { type: 'file', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.webp', class: 'v4-input-file' });
            var fileSummary = el('div', { class: 'v4-hint' }, '未选择文件');
            var noteInput = el('textarea', { class: 'v4-textarea', rows: '2', maxlength: '500', placeholder: '说明（可选，例如：这几题请入库 · 来源 / 章节）' });
            var submitBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--primary' }, '提交投稿');
            var listBox = el('div', { class: 'v4-list' });
            var statusSelect = el('select', { class: 'v4-select', onchange: function () { status = statusSelect.value; page = 1; reload(); } },
                [
                    el('option', { value: '' }, '全部状态'),
                    el('option', { value: 'pending' }, '待处理'),
                    el('option', { value: 'processed' }, '已入库'),
                    el('option', { value: 'rejected' }, '已驳回'),
                    el('option', { value: 'withdrawn' }, '已撤回')
                ]);

            fileInput.addEventListener('change', function () {
                selectedFiles = Array.prototype.slice.call(fileInput.files || []);
                if (selectedFiles.length === 0) {
                    fileSummary.textContent = '未选择文件';
                    return;
                }
                var total = selectedFiles.reduce(function (sum, file) { return sum + file.size; }, 0);
                fileSummary.textContent = '已选 ' + selectedFiles.length + ' 个文件，共 ' + fmtSize(total) + '：' +
                    selectedFiles.map(function (file) { return file.name + '（' + fmtSize(file.size) + '）'; }).join('、');
            });

            submitBtn.addEventListener('click', function () {
                var files = selectedFiles;
                if (files.length === 0) { toast('请先选择 PDF 或题目截图', 'error'); return; }
                if (files.length > MAX_FILES) { toast('一次最多上传 ' + MAX_FILES + ' 个文件', 'error'); return; }
                var total = 0;
                for (var i = 0; i < files.length; i += 1) {
                    var file = files[i];
                    var ext = (file.name.split('.').pop() || '').toLowerCase();
                    if (ALLOWED_EXT.indexOf(ext) === -1) { toast('不支持的文件类型：' + file.name + '（仅限 PDF / PNG / JPG / WEBP）', 'error'); return; }
                    if (file.size > MAX_FILE_BYTES) { toast('文件超过 20MB：' + file.name, 'error'); return; }
                    if (file.size === 0) { toast('文件是空的：' + file.name, 'error'); return; }
                    total += file.size;
                }
                if (total > MAX_TOTAL_BYTES) { toast('全部文件合计超过 60MB', 'error'); return; }

                submitBtn.disabled = true;
                var label = submitBtn.textContent;
                submitBtn.textContent = '提交中…';
                Promise.all(files.map(readFileAsDataUrl)).then(function (datas) {
                    return api('/submissions', {
                        method: 'POST',
                        body: {
                            files: files.map(function (file, index) { return { name: file.name, data: datas[index] }; }),
                            note: noteInput.value
                        }
                    });
                }).then(function (res) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = label;
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        toast(UI.errorMessage(res, '投稿提交失败'), 'error');
                        return;
                    }
                    toast('已提交投稿 ' + res.json.data.id + '，等待管理员审核入库', 'success');
                    fileInput.value = '';
                    noteInput.value = '';
                    selectedFiles = [];
                    fileSummary.textContent = '未选择文件';
                    page = 1;
                    statusSelect.value = '';
                    status = '';
                    reload();
                }).catch(function (error) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = label;
                    toast(String(error && error.message ? error.message : error), 'error');
                });
            });

            container.appendChild(el('section', { class: 'v4-card' }, [
                el('h3', { class: 'v4-section-title', text: '提交投稿' }),
                el('p', { class: 'v4-hint' }, '上传 PDF 文件或题目截图（1–10 个文件，单个 ≤20MB，合计 ≤60MB）。管理员审核后会自行入库。'),
                el('div', { class: 'v4-form-row' }, [fileInput, fileSummary]),
                el('div', { class: 'v4-form-row' }, [noteInput]),
                el('div', { class: 'v4-form-row v4-form-row--end' }, [submitBtn])
            ]));

            container.appendChild(el('section', { class: 'v4-card' }, [
                el('div', { class: 'v4-toolbar' }, [
                    el('h3', { class: 'v4-section-title', text: '我的投稿' }),
                    el('div', { class: 'v4-toolbar-right' }, [
                        statusSelect,
                        el('button', { type: 'button', class: 'v4-btn', onclick: function () { page = 1; reload(); } }, '刷新')
                    ])
                ]),
                listBox
            ]));

            function reload() { void loadList(); }

            function loadList() {
                listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                return api('/submissions?page=' + page + '&pageSize=20' + (status ? '&status=' + encodeURIComponent(status) : '')).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '投稿列表加载失败')));
                        return;
                    }
                    renderList(res.json.data);
                }).catch(function (error) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '投稿列表加载失败：' + error.message));
                });
            }

            function renderList(data) {
                listBox.replaceChildren();
                if (!data.items || data.items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '还没有投稿。可在上方选择 PDF 或题目截图提交。'));
                    return;
                }
                data.items.forEach(function (item) {
                    var detail = el('div', { class: 'v4-detail', hidden: true });
                    var toggle = el('button', { type: 'button', class: 'v4-link-btn' }, '查看详情');
                    toggle.addEventListener('click', function () {
                        if (!detail.hidden) { detail.hidden = true; toggle.textContent = '查看详情'; return; }
                        detail.hidden = false;
                        toggle.textContent = '收起';
                        detail.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                        api('/submissions/' + encodeURIComponent(item.id)).then(function (res) {
                            if (!res.ok || !res.json || res.json.ok !== true) {
                                detail.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '详情加载失败')));
                                return;
                            }
                            renderDetail(detail, res.json.data);
                        });
                    });
                    var actions = [toggle];
                    if (item.status === 'pending') {
                        actions.push(el('button', {
                            type: 'button', class: 'v4-btn v4-btn--danger v4-btn--sm',
                            onclick: function () {
                                UI.confirm('确定撤回这条投稿吗？', { danger: true, okLabel: '撤回' }).then(function (yes) {
                                    if (!yes) return;
                                    api('/submissions/' + encodeURIComponent(item.id) + '/withdraw', { method: 'POST', body: {} }).then(function (res) {
                                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '撤回失败'), 'error'); return; }
                                        toast('已撤回投稿 ' + item.id, 'success');
                                        reload();
                                    });
                                });
                            }
                        }, '撤回'));
                    }
                    listBox.appendChild(el('div', { class: 'v4-row' }, [
                        el('div', { class: 'v4-row-head' }, [
                            el('span', { class: 'v4-row-title', text: item.id }),
                            badge(item.status),
                            el('span', { class: 'v4-hint', text: fmtTime(item.createdAt) + ' · ' + (item.files ? item.files.length : 0) + ' 个文件' }),
                            el('span', { class: 'v4-row-actions' }, actions)
                        ]),
                        item.note ? el('div', { class: 'v4-row-note', text: item.note }) : null,
                        item.status === 'rejected' && item.handleNote ? el('div', { class: 'v4-row-note v4-text--error', text: '驳回原因：' + item.handleNote }) : null,
                        detail
                    ]));
                });
            }

            function renderDetail(box, data) {
                box.replaceChildren();
                var sub = data.submission || {};
                box.appendChild(el('div', { class: 'v4-kv' }, [
                    el('div', {}, [el('b', {}, '提交人：'), document.createTextNode(sub.submitterName || '')]),
                    el('div', {}, [el('b', {}, '提交时间：'), document.createTextNode(fmtTime(sub.createdAt))]),
                    sub.publishedQuestionId ? el('div', {}, [el('b', {}, '入库题号：'), document.createTextNode(sub.publishedQuestionId)]) : null,
                    sub.handleNote ? el('div', {}, [el('b', {}, '处理备注：'), document.createTextNode(sub.handleNote)]) : null
                ]));
                (data.files || []).forEach(function (file) {
                    box.appendChild(el('div', { class: 'v4-file-row' }, [
                        el('span', {}, file.index + '. ' + file.name + '（' + fmtSize(file.size) + '）'),
                        el('a', { class: 'v4-link', href: UI.API + '/submissions/' + encodeURIComponent(sub.id) + '/files/' + file.index, target: '_blank', rel: 'noopener' }, '查看'),
                        el('a', { class: 'v4-link', href: UI.API + '/submissions/' + encodeURIComponent(sub.id) + '/files/' + file.index + '?download=1' }, '下载')
                    ]));
                });
            }

            void loadList();
        }
    });

    /* ------------------------------------------------------------------ 我的纠错（全角色） */

    UI.registerView({
        hash: '#/corrections',
        title: '纠错',
        launcherLabel: '我的纠错',
        roles: ['admin', 'teacher', 'student'],
        mount: function (container) {
            var page = 1;
            var status = '';
            var listBox = el('div', { class: 'v4-list' });
            var qInput = el('input', { class: 'v4-input', type: 'text', placeholder: '题目编号（如 PHY-2027-0001）', maxlength: '40' });
            var contentInput = el('textarea', { class: 'v4-textarea', rows: '3', maxlength: '1000', placeholder: '这道题哪里有问题（错别字 / 答案 / 解析 / 公式…）' });
            var submitBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--primary' }, '提交纠错');
            var statusSelect = el('select', { class: 'v4-select', onchange: function () { status = statusSelect.value; page = 1; reload(); } }, [
                el('option', { value: '' }, '全部状态'),
                el('option', { value: 'open' }, '待处理'),
                el('option', { value: 'resolved' }, '已处理'),
                el('option', { value: 'rejected' }, '已驳回')
            ]);

            submitBtn.addEventListener('click', function () {
                var qid = qInput.value.trim();
                if (!qid) { toast('请填写题目编号', 'error'); return; }
                if (!contentInput.value.trim()) { toast('请填写纠错内容', 'error'); return; }
                submitBtn.disabled = true;
                var label = submitBtn.textContent;
                submitBtn.textContent = '提交中…';
                api('/corrections', { method: 'POST', body: { questionId: qid, content: contentInput.value } }).then(function (res) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = label;
                    if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '提交失败'), 'error'); return; }
                    toast('已提交纠错 ' + res.json.data.id, 'success');
                    qInput.value = '';
                    contentInput.value = '';
                    page = 1;
                    reload();
                }).catch(function (error) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = label;
                    toast(String(error.message || error), 'error');
                });
            });

            container.appendChild(el('section', { class: 'v4-card' }, [
                el('h3', { class: 'v4-section-title', text: '提交纠错' }),
                el('p', { class: 'v4-hint' }, '也可以在题目卡片上点「纠错」按钮直接填写。'),
                el('div', { class: 'v4-form-row' }, [qInput]),
                el('div', { class: 'v4-form-row' }, [contentInput]),
                el('div', { class: 'v4-form-row v4-form-row--end' }, [submitBtn])
            ]));

            container.appendChild(el('section', { class: 'v4-card' }, [
                el('div', { class: 'v4-toolbar' }, [
                    el('h3', { class: 'v4-section-title', text: '我的纠错' }),
                    el('div', { class: 'v4-toolbar-right' }, [
                        statusSelect,
                        el('button', { type: 'button', class: 'v4-btn', onclick: function () { page = 1; reload(); } }, '刷新')
                    ])
                ]),
                listBox
            ]));

            function reload() { void loadList(); }

            function loadList() {
                listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                api('/corrections?page=' + page + '&pageSize=20' + (status ? '&status=' + encodeURIComponent(status) : '')).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '纠错列表加载失败')));
                        return;
                    }
                    var data = res.json.data;
                    listBox.replaceChildren();
                    if (!data.items || data.items.length === 0) {
                        listBox.appendChild(el('p', { class: 'v4-empty' }, '还没有纠错记录'));
                        return;
                    }
                    data.items.forEach(function (item) {
                        listBox.appendChild(el('div', { class: 'v4-row' }, [
                            el('div', { class: 'v4-row-head' }, [
                                el('span', { class: 'v4-row-title', text: item.questionId }),
                                badge(item.status),
                                el('span', { class: 'v4-hint', text: fmtTime(item.createdAt) + (item.submitterName ? ' · ' + item.submitterName : '') })
                            ]),
                            el('div', { class: 'v4-row-note', text: item.content }),
                            item.handleNote ? el('div', { class: 'v4-row-note v4-hint', text: '处理说明：' + item.handleNote }) : null
                        ]));
                    });
                }).catch(function (error) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '纠错列表加载失败：' + error.message));
                });
            }

            void loadList();
        }
    });

    /* ------------------------------------------------------------------ 我的收藏（M9：全角色统一复用 v3 题卡/试卷卡） */

    function roleOfUser() {
        return (UI.state.user && UI.state.user.role)
            || (window.PB4Auth && window.PB4Auth.user && (window.PB4Auth.user() || {}).role) || '';
    }

    function meUser() {
        return (window.PB4Auth && window.PB4Auth.user && window.PB4Auth.user()) || UI.state.user || {};
    }

    /* v3 精品卷 nodes 小客户端（写请求的 CSRF 由 v4-auth 的 fetch 包装自动注入） */
    function v3Request(method, url, body) {
        var init = { method: method, credentials: 'same-origin', headers: { accept: 'application/json' } };
        if (body !== undefined) {
            init.headers['content-type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        return fetch(url, init).then(function (res) {
            return res.text().then(function (text) {
                var json = null;
                try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
                return { ok: res.ok, status: res.status, json: json };
            });
        });
    }

    function v3Error(res, fallback) {
        if (res && res.json) {
            if (typeof res.json.error === 'string' && res.json.error) return res.json.error;
            if (res.json.error && res.json.error.message) return res.json.error.message;
            if (typeof res.json.message === 'string' && res.json.message) return res.json.message;
        }
        return fallback || ('请求失败（' + (res && res.status) + '）');
    }

    /** 回退：v3 渲染器不可用时的极简题目收藏（正常不会走到） */
    function mountSimpleFavorites(container) {
        var page = 1;
        var listBox = el('div', { class: 'v4-list' });
        var qInput = el('input', { class: 'v4-input', type: 'text', placeholder: '题目编号（如 PHY-2027-0001）', maxlength: '40' });
        var addBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--primary' }, '收藏');
        addBtn.addEventListener('click', function () {
            var qid = qInput.value.trim();
            if (!qid) { toast('请填写题目编号', 'error'); return; }
            api('/me/favorites/' + encodeURIComponent(qid), { method: 'PUT' }).then(function (res) {
                if (!res.ok) { toast(UI.errorMessage(res, '收藏失败'), 'error'); return; }
                if (favSet) { favSet.add(qid); applyFavButtons(); } else { ensureFavs(); }
                toast('已收藏 ' + qid, 'success');
                qInput.value = '';
                page = 1;
                reload();
            });
        });
        container.appendChild(el('section', { class: 'v4-card' }, [
            el('div', { class: 'v4-card-head' }, [
                el('h3', { class: 'v4-section-title', text: '按题号收藏' }),
                el('span', { class: 'v4-hint', text: '也可以在题库列表 / 试卷详情的题卡上点「☆ 收藏」' })
            ]),
            el('div', { class: 'v4-form-row v4-form-row--inline' }, [qInput, addBtn])
        ]));
        container.appendChild(el('section', { class: 'v4-card' }, [listBox]));
        function reload() { void loadList(); }
        function loadList() {
            listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
            api('/me/favorites?page=' + page + '&pageSize=20').then(function (res) {
                if (!res.ok || !res.json || res.json.ok !== true) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '收藏加载失败')));
                    return;
                }
                var data = res.json.data;
                listBox.replaceChildren();
                if (!data.items || data.items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '还没有收藏。在题库列表或试卷详情的题卡上点「☆ 收藏」即可。'));
                }
                (data.items || []).forEach(function (item) {
                    var excerpt = String(item.excerpt || '').length > 160 ? String(item.excerpt).slice(0, 160) + '…' : (item.excerpt || '');
                    listBox.appendChild(el('div', { class: 'v4-row' }, [
                        el('div', { class: 'v4-row-head' }, [
                            el('span', { class: 'v4-row-title', text: item.id }),
                            el('span', { class: 'v4-hint', text: (item.type || '') + ' · 收藏于 ' + fmtTime(item.favoritedAt) }),
                            el('span', { class: 'v4-row-actions' }, [
                                el('button', {
                                    type: 'button', class: 'v4-btn v4-btn--danger v4-btn--sm',
                                    onclick: function () {
                                        api('/me/favorites/' + encodeURIComponent(item.id), { method: 'DELETE' }).then(function (res) {
                                            if (!res.ok) { toast(UI.errorMessage(res, '取消收藏失败'), 'error'); return; }
                                            if (favSet) { favSet.delete(item.id); applyFavButtons(); }
                                            toast('已取消收藏 ' + item.id, 'success');
                                            reload();
                                        });
                                    }
                                }, '取消收藏')
                            ])
                        ]),
                        excerpt ? el('div', { class: 'v4-row-note', text: excerpt }) : null
                    ]));
                });
                if (data.missing && data.missing.length > 0) {
                    listBox.appendChild(el('p', { class: 'v4-hint' }, '部分收藏的题目已不存在：' + data.missing.join('、')));
                }
            }).catch(function (error) {
                listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '收藏加载失败：' + error.message));
            });
        }
        void loadList();
    }

    /** M9：统一收藏页（题目= v3 题卡列表；教师/管理员另有试卷 tab，卡片复用 v3 .pg-card） */
    function mountV3Favorites(container) {
        var PB3 = window.__pbQuestionRender;
        var role = roleOfUser();
        var isStudent = role === 'student';
        var isTeacher = role === 'teacher';
        var isAdmin = role === 'admin';

        var st = {
            active: 'questions',
            counts: { q: null, p: null },
            q: { page: 1, pageSize: 20, total: 0, pages: 1, items: [] },
            p: { page: 1, pageSize: 20, total: 0, pages: 1, items: [], missing: [] }
        };

        var navBox = el('div', { class: 'v4-fav-nav', role: 'tablist', 'aria-label': '收藏分类' });
        var bodyBox = el('div', { class: 'v4-fav-body' });
        container.appendChild(el('p', { class: 'v4-hint v4-fav-note' }, '收藏只记录题号 / 卷号引用，不复制题目与试卷；取消收藏不影响原题原卷。'));
        if (!isStudent) container.appendChild(navBox);
        container.appendChild(bodyBox);

        function renderNav() {
            if (isStudent) return;
            var qCount = st.counts.q == null ? '—' : String(st.counts.q);
            var pCount = st.counts.p == null ? '—' : String(st.counts.p);
            function navCard(kind, label, value, unit, foot, iconText) {
                return el('button', {
                    type: 'button', role: 'tab', 'aria-selected': st.active === kind ? 'true' : 'false',
                    class: 'v4-stage-card v4-fav-nav-card' + (st.active === kind ? ' is-active' : ''),
                    'data-fav-tab': kind,
                    onclick: function () { switchTab(kind); }
                }, [
                    el('div', { class: 'v4-stage-card-head' }, [
                        el('span', { class: 'v4-stage-card-label', text: label }),
                        el('span', { class: 'v4-stage-card-icon', 'aria-hidden': 'true', text: iconText })
                    ]),
                    el('div', { class: 'v4-stage-card-value' }, [
                        el('span', { id: 'v4-fav-count-' + kind, text: value }),
                        el('small', { text: ' ' + unit })
                    ]),
                    el('div', { class: 'v4-stage-card-foot', text: foot })
                ]);
            }
            navBox.replaceChildren(
                navCard('questions', '题目收藏', qCount, '题', '题库式题卡：收藏 / 纠错 / 加入试题栏', '题'),
                navCard('papers', '试卷收藏', pCount, '套', '精品卷式卡片：打开 / 复制到我的试卷 / 管理', '卷')
            );
        }

        function loadCounts() {
            api('/me/favorites?page=1&pageSize=1').then(function (res) {
                if (res.ok && res.json && res.json.ok === true) {
                    st.counts.q = Number(res.json.data.total) || 0;
                    renderNav();
                }
            }).catch(function () { /* ignore */ });
            if (isStudent) return;
            api('/me/paper-favorites?page=1&pageSize=1').then(function (res) {
                if (res.ok && res.json && res.json.ok === true) {
                    st.counts.p = Number(res.json.data.total) || 0;
                    renderNav();
                }
            }).catch(function () { /* ignore */ });
        }

        /* ---------------------------- 题目收藏（v3 题卡完整管线：q.tex / 公式 / 双态答案 / 试题栏） ---------------------------- */
        function renderQuestionTab() {
            bodyBox.replaceChildren();
            var addInput = el('input', { class: 'v4-input v4-input--sm', type: 'text', placeholder: '按题号收藏（如 PHY-2027-0001）', maxlength: '40' });
            var addBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--sm' }, '收藏');
            addBtn.addEventListener('click', function () {
                var qid = addInput.value.trim();
                if (!qid) { toast('请填写题目编号', 'error'); return; }
                api('/me/favorites/' + encodeURIComponent(qid), { method: 'PUT' }).then(function (res) {
                    if (!res.ok) { toast(UI.errorMessage(res, '收藏失败'), 'error'); return; }
                    if (favSet) { favSet.add(qid); applyFavButtons(); } else { ensureFavs(); }
                    try { document.dispatchEvent(new CustomEvent('pb4:favorites-changed', { detail: { qid: qid, active: true } })); } catch (e) { /* ignore */ }
                    toast('已收藏 ' + qid, 'success');
                    addInput.value = '';
                    st.q.page = 1;
                    loadQ();
                    loadCounts();
                }).catch(function () { toast('网络异常，请稍后重试', 'error'); });
            });

            var head = el('div', { class: 'v4-fav-tab-head' }, [
                el('span', { class: 'v4-hint', text: '题卡与题库页同源：点「★ 已收藏」取消收藏；「纠错」提交纠错' + (isStudent ? '' : '；「加入试题栏」后可到精品卷 →「我的试卷」建卷') + '。' }),
                el('span', { class: 'v4-fav-inline-form' }, [addInput, addBtn])
            ]);
            var cards = el('div', { class: 'v4-fav-qcards', id: 'v4-fav-qcards' });
            var pagerBox = el('div', { class: 'v4-pager-wrap' });
            bodyBox.appendChild(el('div', { class: 'v4-fav-tab' }, [head, cards, pagerBox]));

            function loadQ() {
                cards.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                pagerBox.replaceChildren();
                api('/me/favorites?page=' + st.q.page + '&pageSize=' + st.q.pageSize).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        cards.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '收藏加载失败')));
                        return;
                    }
                    var data = res.json.data || {};
                    st.q.items = data.items || [];
                    st.q.total = Number(data.total) || 0;
                    st.q.pages = Number(data.pages) || 1;
                    st.counts.q = st.q.total;
                    renderNav();
                    if (!st.q.items.length) {
                        cards.replaceChildren(el('div', { class: 'v4-card v4-fav-empty' }, [
                            el('p', { class: 'v4-empty', text: '还没有收藏题目。到题库列表或试卷详情的题卡上点「☆ 收藏」即可。' }),
                            isStudent ? null : el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { window.location.hash = '#/bank'; } }, '去题库看看')
                        ]));
                        return;
                    }
                    // 复用 v3 题卡列表（loadTexts → renderQuestionCard；含 q.tex→GuaMarkdown→KaTeX、题图、点击切答案、试题栏）
                    Promise.resolve(PB3.mountCardList(cards, st.q.items)).then(function () {
                        pagerBox.replaceChildren(st.q.total > st.q.pageSize ? UI.pager({
                            page: st.q.page, pageSize: st.q.pageSize, total: st.q.total, pages: st.q.pages,
                            sizes: [20, 50],
                            onPage: function (pg) { st.q.page = pg; loadQ(); },
                            onSize: function (sz) { st.q.pageSize = sz; st.q.page = 1; loadQ(); }
                        }) : '');
                    }).catch(function (error) {
                        cards.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '题卡渲染失败：' + (error && error.message ? error.message : error)));
                    });
                }).catch(function (error) {
                    cards.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '收藏加载失败：' + error.message));
                });
            }
            loadQ();
        }

        /* ---------------------------- 试卷收藏（v3 .pg-card 壳 + v4 操作） ---------------------------- */
        function renderPaperTab() {
            bodyBox.replaceChildren();
            var list = el('div', { class: 'v4-pg-stack', id: 'v4-fav-papers' });
            var pagerBox = el('div', { class: 'v4-pager-wrap' });
            bodyBox.appendChild(el('div', { class: 'v4-fav-tab' }, [
                el('div', { class: 'v4-fav-tab-head' }, [
                    el('span', { class: 'v4-hint', text: '收藏的试卷不复制副本；公共卷只读可「复制到我的试卷」，自己的卷可改名 / 删除 / 发布。' }),
                    el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { window.location.hash = '#/papers'; } }, '去精品卷 › 我的试卷')
                ]),
                list,
                pagerBox
            ]));
            var treeNodes = [];
            var nodesById = {};

            function refresh() { loadP(); }

            function openPaperDetail(item) { window.location.hash = '#/papers/' + encodeURIComponent(item.paperId); }

            function openPublishFor(item) {
                if (!window.PB4Papers || typeof window.PB4Papers.loadTree !== 'function') { toast('发布组件未就绪', 'error'); return; }
                window.PB4Papers.loadTree().then(function (tree) {
                    var nodes = (tree && tree.ok === true && tree.paperTree && tree.paperTree.nodes) || [];
                    var node = null;
                    nodes.forEach(function (n) { if (n && n.id === item.paperId) node = n; });
                    if (!node) { toast('试卷不存在或已不可见', 'error'); refresh(); return; }
                    window.PB4Papers.openPublishDialog(node, { onDone: function () { loadP(); loadCounts(); } });
                }).catch(function () { toast('读取试卷失败', 'error'); });
            }

            function rename(item) {
                var input = el('input', { class: 'v4-input', type: 'text', value: item.name || '', maxlength: '120' });
                UI.modal({
                    title: '重命名试卷',
                    content: [el('label', { class: 'v4-field' }, [el('span', { class: 'v4-field-label', text: '试卷名称' }), input])],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '保存', primary: true,
                            onClick: function (close, button) {
                                var name = input.value.trim();
                                if (!name) { toast('名称不能为空', 'error'); return; }
                                button.disabled = true;
                                v3Request('PATCH', '/physics-bank-v2/papers/nodes/' + encodeURIComponent(item.paperId), { name: name }).then(function (res) {
                                    button.disabled = false;
                                    if (!res.ok || !res.json || res.json.ok !== true) { toast(v3Error(res, '重命名失败'), 'error'); return; }
                                    toast('已重命名为「' + name + '」', 'success');
                                    close();
                                    refresh();
                                }).catch(function () { button.disabled = false; toast('网络异常，请稍后重试', 'error'); });
                            }
                        }
                    ]
                });
                setTimeout(function () { input.focus(); input.select(); }, 30);
            }

            function removePaper(item) {
                UI.confirm('删除试卷「' + (item.name || item.paperId) + '」？只删试卷集合（「我的试卷」里的这一套），不影响题库题目本体。', { title: '删除试卷', okLabel: '删除', danger: true }).then(function (yes) {
                    if (!yes) return;
                    v3Request('DELETE', '/physics-bank-v2/papers/nodes/' + encodeURIComponent(item.paperId)).then(function (res) {
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(v3Error(res, '删除失败'), 'error'); return; }
                        toast('已删除试卷', 'success');
                        refresh();
                    }).catch(function () { toast('网络异常，请稍后重试', 'error'); });
                });
            }

            function copyToSpace(item, btn) {
                if (btn.dataset.busy === '1') return;
                btn.dataset.busy = '1';
                btn.disabled = true;
                v3Request('POST', '/physics-bank-v2/papers/nodes/' + encodeURIComponent(item.paperId) + '/copy', {}).then(function (res) {
                    btn.dataset.busy = '';
                    btn.disabled = false;
                    if (!res.ok || !res.json || res.json.ok !== true) { toast(v3Error(res, '复制失败'), 'error'); return; }
                    var copied = res.json.node && res.json.node.name ? res.json.node.name : '副本';
                    toast('已复制到「我的试卷」：' + copied, 'success');
                }).catch(function () {
                    btn.dataset.busy = '';
                    btn.disabled = false;
                    toast('网络异常，请稍后重试', 'error');
                });
            }

            function unfavorite(item) {
                api('/me/paper-favorites/' + encodeURIComponent(item.paperId), { method: 'DELETE' }).then(function (res) {
                    if (!res.ok) { toast(UI.errorMessage(res, '取消收藏失败'), 'error'); return; }
                    toast('已取消收藏这份试卷', 'success');
                    loadCounts();
                    refresh();
                });
            }

            function actionsOf(item) {
                var user = meUser();
                var mine = item.mine === true;
                var pub = item.published === true ? item : null;
                var canManagePublish = pub && (isAdmin || item.publisherId === user.id);
                var btns = [];
                btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPaperDetail(item); } }, '打开详情'));
                btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm v4-fav-paper-btn is-active', title: '取消收藏这份试卷', onclick: function () { unfavorite(item); } }, '★ 已收藏'));
                if (mine) {
                    if (!pub) {
                        btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishFor(item); } }, '发布…'));
                    } else if (canManagePublish) {
                        btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishFor(item); } }, '已发布 · 管理…'));
                    }
                    btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { rename(item); } }, '重命名'));
                    btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm v4-btn--danger', onclick: function () { removePaper(item); } }, '删除'));
                } else if (isTeacher) {
                    btns.push(el('button', {
                        type: 'button', class: 'btn btn--ghost btn--sm',
                        onclick: function (event) { copyToSpace(item, event.currentTarget); }
                    }, '复制到我的试卷'));
                    if (pub && item.publisherId === user.id) {
                        btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishFor(item); } }, '已发布 · 管理…'));
                    }
                } else if (isAdmin) {
                    btns.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishFor(item); } }, pub ? '已发布 · 管理…' : '发布…'));
                }
                return btns;
            }

            function renderList() {
                list.replaceChildren();
                if (!st.p.items.length) {
                    list.appendChild(el('div', { class: 'v4-card v4-fav-empty' }, [
                        el('p', { class: 'v4-empty', text: '还没有收藏试卷。在精品卷书架卡片、试卷详情或这里点「☆ 收藏」即可。' }),
                        el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { window.location.hash = '#/papers'; } }, '去精品卷看看')
                    ]));
                    pagerBox.replaceChildren();
                    return;
                }
                var missing = [];
                st.p.items.forEach(function (item) {
                    var node = nodesById[item.paperId];
                    if (!node) {
                        var found = null;
                        treeNodes.forEach(function (n) { if (n && n.id === item.paperId) found = n; });
                        node = found;
                    }
                    if (!node) { missing.push(item.paperId); return; }
                    var chips = [
                        { text: item.mine ? '我的试卷' : '公共' },
                        item.published ? { text: '已发布' } : null
                    ].filter(Boolean);
                    // M9：用 v3 精品卷 .pg-card 外壳（标题/标签/题数/文件夹/更新/来源），操作区放 v4 按钮
                    var card = UI.pgCard(node, actionsOf(item), chips, function () { openPaperDetail(item); });
                    list.appendChild(card);
                });
                if (missing.length > 0) {
                    list.appendChild(el('p', { class: 'v4-hint' }, '部分收藏的试卷已不存在或不可见：' + missing.join('、')));
                }
                pagerBox.replaceChildren(st.p.total > st.p.pageSize ? UI.pager({
                    page: st.p.page, pageSize: st.p.pageSize, total: st.p.total, pages: st.p.pages,
                    sizes: [20, 50],
                    onPage: function (pg) { st.p.page = pg; loadP(); },
                    onSize: function (sz) { st.p.pageSize = sz; st.p.page = 1; loadP(); }
                }) : '');
            }

            function loadP() {
                list.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                var ensure = (window.__pbV3Papers && typeof window.__pbV3Papers.ensureNodes === 'function')
                    ? window.__pbV3Papers.ensureNodes().catch(function () { return []; })
                    : Promise.resolve([]);
                var treeP = (window.PB4Papers && typeof window.PB4Papers.loadTree === 'function')
                    ? window.PB4Papers.loadTree().catch(function () { return null; })
                    : Promise.resolve(null);
                Promise.all([api('/me/paper-favorites?page=' + st.p.page + '&pageSize=' + st.p.pageSize), treeP, ensure])
                    .then(function (arr) {
                        var res = arr[0];
                        if (!res.ok || !res.json || res.json.ok !== true) {
                            list.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '试卷收藏加载失败')));
                            return;
                        }
                        var data = res.json.data || {};
                        st.p.items = data.items || [];
                        st.p.missing = data.missing || [];
                        st.p.total = Number(data.total) || 0;
                        st.p.pages = Number(data.pages) || 1;
                        st.counts.p = st.p.total;
                        var tree = arr[1];
                        treeNodes = (tree && tree.ok === true && tree.paperTree && tree.paperTree.nodes) || [];
                        nodesById = {};
                        treeNodes.forEach(function (n) { if (n && n.id) nodesById[n.id] = n; });
                        renderNav();
                        renderList();
                        if (st.p.missing && st.p.missing.length > 0) {
                            list.appendChild(el('p', { class: 'v4-hint' }, '部分收藏的试卷已不存在或不可见：' + st.p.missing.join('、')));
                        }
                    }).catch(function (error) {
                        list.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '试卷收藏加载失败：' + error.message));
                    });
            }
            loadP();
        }

        function switchTab(kind) {
            if (isStudent) kind = 'questions';
            if (kind !== 'questions' && kind !== 'papers') return;
            st.active = kind;
            renderNav();
            if (st.active === 'questions') renderQuestionTab();
            else renderPaperTab();
        }

        function onFavChanged() {
            if (!container.isConnected) return;
            loadCounts();
            if (st.active === 'questions') switchTab('questions');
        }
        function onPaperFavChanged() {
            if (!container.isConnected) return;
            loadCounts();
            if (st.active === 'papers') switchTab('papers');
        }
        document.addEventListener('pb4:favorites-changed', onFavChanged);
        document.addEventListener('pb4:paper-favorites-changed', onPaperFavChanged);

        renderNav();
        loadCounts();
        switchTab('questions');
    }

    UI.registerView({
        hash: '#/favorites',
        title: '我的收藏',
        subtitle: '题目收藏（v3 题卡：公式/题图/双态答案）与试卷收藏（v3 试卷卡）；只存引用、不复制记录',
        launcherLabel: '我的收藏',
        roles: ['admin', 'teacher', 'student'],
        mount: function (container) {
            var PB3 = window.__pbQuestionRender;
            if (PB3 && typeof PB3.mountCardList === 'function') mountV3Favorites(container);
            else mountSimpleFavorites(container);
        }
    });

    /* ------------------------------------------------------------------ 我的学生（教师：统一答案开关 + 名下学生） */

    UI.registerView({
        hash: '#/my-students',
        title: '我的学生',
        launcherLabel: '我的学生',
        roles: ['teacher'],
        mount: function (container) {
            var listBox = el('div', { class: 'v4-list' });
            var toggle = el('input', { type: 'checkbox', id: 'v4-student-answer-access' });
            var state = { answerAccess: false, students: [] };

            var card = el('div', { class: 'v4-card' }, [
                el('h3', { class: 'v4-section-title' }, '学生答案可见性'),
                el('p', { class: 'v4-hint' }, '开启后，我名下的学生可在线查看答案与解析（按卷发布时的答案覆盖优先）。学生下载的试卷 PDF 始终不含答案。'),
                el('label', { class: 'v4-check', for: 'v4-student-answer-access' }, [toggle, el('span', {}, '我的学生可查看答案与解析')]),
                el('p', { class: 'v4-hint' }, '修改即时生效，无需学生重新登录。')
            ]);
            var listCard = el('div', { class: 'v4-card' }, [
                el('h3', { class: 'v4-section-title' }, '名下学生'),
                listBox
            ]);
            container.appendChild(card);
            container.appendChild(listCard);

            function renderStudents() {
                listBox.replaceChildren();
                if (!state.students || state.students.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '名下暂无学生（请管理员为学生账号绑定所属老师）。'));
                    return;
                }
                state.students.forEach(function (student) {
                    var active = student.status !== 'disabled';
                    listBox.appendChild(el('div', { class: 'v4-row' }, [
                        el('div', { class: 'v4-row-head' }, [
                            el('span', { class: 'v4-row-title', text: student.displayName || student.username }),
                            el('span', { class: 'v4-hint', text: student.username }),
                            el('span', { class: 'v4-badge ' + (active ? 'v4-badge--processed' : 'v4-badge--withdrawn') }, active ? '启用' : '禁用')
                        ])
                    ]));
                });
            }

            function load() {
                api('/teacher/profile').then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        toast(UI.errorMessage(res, '加载失败'), 'error');
                        return;
                    }
                    var data = res.json.data || {};
                    state.answerAccess = data.studentAnswerAccess === true;
                    state.students = data.students || [];
                    toggle.checked = state.answerAccess;
                    renderStudents();
                }).catch(function (error) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '加载失败：' + error.message));
                });
            }

            toggle.addEventListener('change', function () {
                var next = toggle.checked;
                toggle.disabled = true;
                api('/teacher/settings', { method: 'PUT', body: { studentAnswerAccess: next } }).then(function (res) {
                    toggle.disabled = false;
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        toggle.checked = !next;
                        toast(UI.errorMessage(res, '保存失败'), 'error');
                        return;
                    }
                    state.answerAccess = next;
                    toast(next ? '已开启：学生可查看答案与解析' : '已关闭：学生不可查看答案与解析', 'success');
                }).catch(function (error) {
                    toggle.disabled = false;
                    toggle.checked = !next;
                    toast(String(error.message || error), 'error');
                });
            });

            void load();
        }
    });

    /* ------------------------------------------------------------------ 题卡「纠错」按钮 → 对话框 */

    function openCorrectionDialog(questionId) {
        var role = UI.state.user ? UI.state.user.role : '';
        if (!UI.state.user) { toast('请先登录', 'error'); return; }
        if (role === 'admin') { toast('管理员请直接编辑题目', 'info'); return; }
        var textarea = el('textarea', { class: 'v4-textarea', rows: '5', maxlength: '1000', placeholder: '这道题哪里有问题（错别字 / 答案 / 解析 / 公式…）' });
        var counter = el('div', { class: 'v4-hint v4-hint--right' }, '0 / 1000');
        textarea.addEventListener('input', function () { counter.textContent = textarea.value.length + ' / 1000'; });
        var dialog = UI.modal({
            title: '纠错 · ' + questionId,
            content: [
                el('p', { class: 'v4-hint' }, '提交后由管理员核对并修改题目。'),
                textarea,
                counter
            ],
            actions: [
                { label: '取消', onClick: function (close) { close(); } },
                {
                    label: '提交', primary: true,
                    onClick: function (close, button) {
                        var content = textarea.value.trim();
                        if (!content) { toast('请填写纠错内容', 'error'); return; }
                        button.disabled = true;
                        var label = button.textContent;
                        button.textContent = '提交中…';
                        api('/corrections', { method: 'POST', body: { questionId: questionId, content: content } }).then(function (res) {
                            button.disabled = false;
                            button.textContent = label;
                            if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '提交失败'), 'error'); return; }
                            toast('已提交纠错，感谢反馈', 'success');
                            close();
                        }).catch(function (error) {
                            button.disabled = false;
                            button.textContent = label;
                            toast(String(error.message || error), 'error');
                        });
                    }
                }
            ]
        });
        setTimeout(function () { textarea.focus(); }, 30);
        return dialog;
    }

    document.addEventListener('click', function (event) {
        var target = event.target && event.target.closest ? event.target.closest('[data-correct-open]') : null;
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        openCorrectionDialog(target.getAttribute('data-correct-open') || '');
    }, true);

    document.addEventListener('click', function (event) {
        var target = event.target && event.target.closest ? event.target.closest('[data-fav-toggle]') : null;
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        toggleFav(target.getAttribute('data-fav-toggle') || '');
    }, true);
})();
