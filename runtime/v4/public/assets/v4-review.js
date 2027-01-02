/*
 * 审核台（M3 · admin · #/review）：
 *   「投稿」tab：待处理投稿列表 → 详情（文件预览/下载、说明）→ 标记已入库（可填题号/备注）/ 驳回（必填原因）/
 *              用智能入库识别（选外部视觉模型 → POST /submissions/{id}/intake，回环调 v3 intake/jobs）
 *   「纠错」tab：纠错列表（状态筛选）→ 填处理说明 → 已处理 / 驳回
 * 管理员改题仍走题库原有编辑入口（本面板不写题目）。
 */
(function () {
    'use strict';
    var UI = window.PB4UI;
    if (!UI) return;
    var el = UI.el;
    var api = UI.api;
    var toast = UI.toast;

    var SUB_STATUS = { pending: '待处理', processed: '已入库', rejected: '已驳回', withdrawn: '已撤回' };
    var COR_STATUS = { open: '待处理', resolved: '已处理', rejected: '已驳回' };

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

    var providersCache = null;
    function loadProviders() {
        if (providersCache !== null) return Promise.resolve(providersCache);
        return UI.apiRaw('/physics-bank-v2/external').then(function (res) {
            var list = (res.ok && res.json && Array.isArray(res.json.providers)) ? res.json.providers : [];
            providersCache = list.filter(function (p) { return p.enabled !== false; });
            return providersCache;
        }).catch(function () { providersCache = []; return providersCache; });
    }

    UI.registerView({
        hash: '#/review',
        title: '审核台',
        launcherLabel: '审核台',
        roles: ['admin'],
        mount: function (container) {
            var body = el('div', { class: 'v4-tab-body' });
            var tabSub = el('button', { type: 'button', class: 'v4-tab v4-tab--active' }, '投稿');
            var tabCor = el('button', { type: 'button', class: 'v4-tab' }, '纠错');
            var tabs = el('div', { class: 'v4-tabs' }, [tabSub, tabCor]);
            var active = 'submissions';

            function setTab(name) {
                active = name;
                tabSub.classList.toggle('v4-tab--active', name === 'submissions');
                tabCor.classList.toggle('v4-tab--active', name === 'corrections');
                body.replaceChildren();
                if (name === 'submissions') mountSubmissions(body);
                else mountCorrections(body);
            }
            tabSub.addEventListener('click', function () { setTab('submissions'); });
            tabCor.addEventListener('click', function () { setTab('corrections'); });

            container.appendChild(tabs);
            container.appendChild(body);
            setTab('submissions');
        }
    });

    /* ---------------- 投稿 tab ---------------- */

    function mountSubmissions(root) {
        var status = 'pending';
        var listBox = el('div', { class: 'v4-split-list' });
        var detailBox = el('div', { class: 'v4-split-detail' }, [el('p', { class: 'v4-empty' }, '在左侧选择一条投稿查看素材')]);
        var statusSelect = el('select', { class: 'v4-select', onchange: function () { status = statusSelect.value; reloadList(); } }, [
            el('option', { value: 'pending' }, '待处理'),
            el('option', { value: '' }, '全部状态'),
            el('option', { value: 'processed' }, '已入库'),
            el('option', { value: 'rejected' }, '已驳回'),
            el('option', { value: 'withdrawn' }, '已撤回')
        ]);
        var countHint = el('span', { class: 'v4-hint' }, '');

        root.appendChild(el('div', { class: 'v4-toolbar' }, [
            el('div', { class: 'v4-toolbar-left' }, [statusSelect, countHint]),
            el('div', { class: 'v4-toolbar-right' }, [
                el('button', { type: 'button', class: 'v4-btn', onclick: reloadList }, '刷新')
            ])
        ]));
        root.appendChild(el('div', { class: 'v4-split' }, [listBox, detailBox]));

        function reloadList() {
            listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
            api('/submissions?page=1&pageSize=50' + (status ? '&status=' + encodeURIComponent(status) : '')).then(function (res) {
                if (!res.ok || !res.json || res.json.ok !== true) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '投稿列表加载失败')));
                    return;
                }
                var data = res.json.data;
                countHint.textContent = '共 ' + data.total + ' 条';
                listBox.replaceChildren();
                if (!data.items || data.items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, status === 'pending' ? '没有待处理的投稿' : '没有投稿'));
                    return;
                }
                data.items.forEach(function (item) {
                    var button = el('button', {
                        type: 'button', class: 'v4-list-item',
                        onclick: function () {
                            Array.prototype.forEach.call(listBox.querySelectorAll('.v4-list-item'), function (node) { node.classList.remove('v4-list-item--active'); });
                            button.classList.add('v4-list-item--active');
                            loadDetail(item.id);
                        }
                    }, [
                        el('div', { class: 'v4-list-item-top' }, [
                            el('span', { class: 'v4-row-title', text: item.id }),
                            el('span', { class: 'v4-badge v4-badge--' + item.status }, SUB_STATUS[item.status] || item.status)
                        ]),
                        el('div', { class: 'v4-hint', text: (item.submitterName || '') + ' · ' + fmtTime(item.createdAt) + ' · ' + (item.files ? item.files.length : 0) + ' 个文件' }),
                        item.note ? el('div', { class: 'v4-list-item-note', text: item.note }) : null
                    ]);
                    listBox.appendChild(button);
                });
            }).catch(function (error) {
                listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '投稿列表加载失败：' + error.message));
            });
        }

        function loadDetail(id) {
            detailBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载详情中…'));
            api('/submissions/' + encodeURIComponent(id)).then(function (res) {
                if (!res.ok || !res.json || res.json.ok !== true) {
                    detailBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '详情加载失败')));
                    return;
                }
                renderDetail(res.json.data);
            });
        }

        function renderDetail(data) {
            var sub = data.submission || {};
            detailBox.replaceChildren();
            detailBox.appendChild(el('div', { class: 'v4-detail-head' }, [
                el('h3', { class: 'v4-section-title', text: sub.id + '（' + (SUB_STATUS[sub.status] || sub.status) + '）' })
            ]));
            detailBox.appendChild(el('div', { class: 'v4-kv' }, [
                el('div', {}, [el('b', {}, '提交人：'), document.createTextNode((sub.submitterName || '') + '（' + sub.submitterId + '）')]),
                el('div', {}, [el('b', {}, '提交时间：'), document.createTextNode(fmtTime(sub.createdAt))]),
                sub.publishedQuestionId ? el('div', {}, [el('b', {}, '入库题号：'), document.createTextNode(sub.publishedQuestionId)]) : null,
                sub.handleNote ? el('div', {}, [el('b', {}, '处理备注：'), document.createTextNode(sub.handleNote)]) : null,
                sub.intakeJobId ? el('div', {}, [el('b', {}, '最近识别任务：'), document.createTextNode(sub.intakeJobId)]) : null,
                sub.note ? el('div', {}, [el('b', {}, '说明：'), document.createTextNode(sub.note)]) : null
            ]));

            (data.files || []).forEach(function (file) {
                var base = UI.API + '/submissions/' + encodeURIComponent(sub.id) + '/files/' + file.index;
                var isImage = /^image\//.test(file.mime || '');
                var preview;
                if (isImage) {
                    preview = el('img', { class: 'v4-preview-img', src: base, alt: file.name, loading: 'lazy' });
                } else {
                    preview = el('iframe', { class: 'v4-preview-pdf', src: base, title: file.name });
                }
                detailBox.appendChild(el('div', { class: 'v4-file-card' }, [
                    el('div', { class: 'v4-file-row' }, [
                        el('span', {}, file.index + '. ' + file.name + '（' + fmtSize(file.size) + '）'),
                        el('a', { class: 'v4-link', href: base, target: '_blank', rel: 'noopener' }, '新窗口打开'),
                        el('a', { class: 'v4-link', href: base + '?download=1' }, '下载')
                    ]),
                    preview
                ]));
            });

            if (sub.status === 'pending') {
                detailBox.appendChild(buildActions(sub, data.files || []));
            }
        }

        function buildActions(sub, files) {
            var wrap = el('div', { class: 'v4-actions-card' });

            // 用智能入库识别
            var providerSelect = el('select', { class: 'v4-select' }, [el('option', { value: '' }, '加载模型中…')]);
            loadProviders().then(function (list) {
                providerSelect.replaceChildren();
                if (list.length === 0) {
                    providerSelect.appendChild(el('option', { value: '' }, '未配置外部视觉模型'));
                    return;
                }
                providerSelect.appendChild(el('option', { value: '' }, '选择识别用模型…'));
                list.forEach(function (p) {
                    providerSelect.appendChild(el('option', { value: p.id }, (p.name || p.id) + (p.model ? '（' + p.model + '）' : '')));
                });
            });
            var intakeBtn = el('button', {
                type: 'button', class: 'v4-btn',
                onclick: function () {
                    var providerId = providerSelect.value;
                    if (!providerId) { toast('请先选择识别用模型', 'error'); return; }
                    intakeBtn.disabled = true;
                    var label = intakeBtn.textContent;
                    intakeBtn.textContent = '创建任务中…';
                    api('/submissions/' + encodeURIComponent(sub.id) + '/intake', { method: 'POST', body: { providerId: providerId } }).then(function (res) {
                        intakeBtn.disabled = false;
                        intakeBtn.textContent = label;
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '识别任务创建失败'), 'error'); return; }
                        toast('识别任务已创建：' + res.json.data.jobId + '，识别完成后到「入库」→暂存批次处理', 'success');
                        loadDetail(sub.id);
                    }).catch(function (error) {
                        intakeBtn.disabled = false;
                        intakeBtn.textContent = label;
                        toast(String(error.message || error), 'error');
                    });
                }
            }, '用智能入库识别');
            wrap.appendChild(el('div', { class: 'v4-action-row' }, [
                el('div', { class: 'v4-action-label' }, '智能识别（识别结果进暂存批次，仍需在「入库」确认入库）'),
                el('div', { class: 'v4-action-line' }, [providerSelect, intakeBtn])
            ]));

            // 标记已入库
            var qidInput = el('input', { class: 'v4-input', type: 'text', placeholder: '入库题号（可选，如 PHY-2027-0123）', maxlength: '40' });
            var noteInput = el('input', { class: 'v4-input', type: 'text', placeholder: '备注（可选）', maxlength: '500' });
            var doneBtn = el('button', {
                type: 'button', class: 'v4-btn v4-btn--primary',
                onclick: function () {
                    doneBtn.disabled = true;
                    api('/submissions/' + encodeURIComponent(sub.id) + '/process', {
                        method: 'POST', body: { publishedQuestionId: qidInput.value.trim() || undefined, note: noteInput.value }
                    }).then(function (res) {
                        doneBtn.disabled = false;
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '标记失败'), 'error'); return; }
                        toast('已标记为已入库', 'success');
                        reloadList();
                        loadDetail(sub.id);
                    });
                }
            }, '标记已入库');
            wrap.appendChild(el('div', { class: 'v4-action-row' }, [
                el('div', { class: 'v4-action-label' }, '标记已入库（管理员自己在入库流程完成后回填）'),
                el('div', { class: 'v4-action-line' }, [qidInput, noteInput, doneBtn])
            ]));

            // 驳回
            var reasonInput = el('textarea', { class: 'v4-textarea', rows: '2', maxlength: '500', placeholder: '驳回原因（必填，会展示给提交人）' });
            var rejectBtn = el('button', {
                type: 'button', class: 'v4-btn v4-btn--danger',
                onclick: function () {
                    if (!reasonInput.value.trim()) { toast('请填写驳回原因', 'error'); return; }
                    rejectBtn.disabled = true;
                    api('/submissions/' + encodeURIComponent(sub.id) + '/reject', { method: 'POST', body: { reviewNote: reasonInput.value } }).then(function (res) {
                        rejectBtn.disabled = false;
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '驳回失败'), 'error'); return; }
                        toast('已驳回该投稿', 'success');
                        reloadList();
                        loadDetail(sub.id);
                    });
                }
            }, '驳回投稿');
            wrap.appendChild(el('div', { class: 'v4-action-row' }, [
                el('div', { class: 'v4-action-label' }, '驳回'),
                el('div', { class: 'v4-action-line' }, [reasonInput, rejectBtn])
            ]));

            return wrap;
        }

        reloadList();
    }

    /* ---------------- 纠错 tab ---------------- */

    function mountCorrections(root) {
        var status = 'open';
        var listBox = el('div', { class: 'v4-list' });
        var countHint = el('span', { class: 'v4-hint' }, '');
        var statusSelect = el('select', { class: 'v4-select', onchange: function () { status = statusSelect.value; reload(); } }, [
            el('option', { value: 'open' }, '待处理'),
            el('option', { value: '' }, '全部状态'),
            el('option', { value: 'resolved' }, '已处理'),
            el('option', { value: 'rejected' }, '已驳回')
        ]);

        root.appendChild(el('div', { class: 'v4-toolbar' }, [
            el('div', { class: 'v4-toolbar-left' }, [statusSelect, countHint]),
            el('div', { class: 'v4-toolbar-right' }, [el('button', { type: 'button', class: 'v4-btn', onclick: reload }, '刷新')])
        ]));
        root.appendChild(listBox);

        function reload() {
            listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
            api('/corrections?page=1&pageSize=50' + (status ? '&status=' + encodeURIComponent(status) : '')).then(function (res) {
                if (!res.ok || !res.json || res.json.ok !== true) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '纠错列表加载失败')));
                    return;
                }
                var data = res.json.data;
                countHint.textContent = '共 ' + data.total + ' 条';
                listBox.replaceChildren();
                if (!data.items || data.items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '没有纠错记录'));
                    return;
                }
                data.items.forEach(function (item) {
                    var noteInput = el('input', { class: 'v4-input', type: 'text', placeholder: '处理说明（可选）', maxlength: '500' });
                    function handle(result) {
                        api('/corrections/' + encodeURIComponent(item.id) + '/resolve', { method: 'POST', body: { result: result, note: noteInput.value } }).then(function (res) {
                            if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '处理失败'), 'error'); return; }
                            toast(result === 'resolved' ? '已标记为已处理' : '已驳回该纠错', 'success');
                            reload();
                        });
                    }
                    var actions = [];
                    if (item.status === 'open') {
                        actions.push(el('div', { class: 'v4-action-line' }, [
                            noteInput,
                            el('button', { type: 'button', class: 'v4-btn v4-btn--primary', onclick: function () { handle('resolved'); } }, '已处理'),
                            el('button', { type: 'button', class: 'v4-btn v4-btn--danger', onclick: function () { handle('rejected'); } }, '驳回')
                        ]));
                        actions.push(el('p', { class: 'v4-hint' }, '先在题库里编辑改正题目，再回来点「已处理」。'));
                    }
                    listBox.appendChild(el('div', { class: 'v4-row' }, [
                        el('div', { class: 'v4-row-head' }, [
                            el('span', { class: 'v4-row-title', text: item.questionId }),
                            el('span', { class: 'v4-badge v4-badge--' + item.status }, COR_STATUS[item.status] || item.status),
                            el('span', { class: 'v4-hint', text: (item.submitterName || '') + '（' + (item.submitterRole || '') + '）· ' + fmtTime(item.createdAt) + ' · ' + item.id })
                        ]),
                        el('div', { class: 'v4-row-note v4-pre', text: item.content }),
                        item.handleNote ? el('div', { class: 'v4-row-note v4-hint', text: '处理说明：' + item.handleNote + '（' + fmtTime(item.handledAt) + '）' }) : null,
                        actions.length ? el('div', { class: 'v4-row-actions-row' }, actions) : null
                    ]));
                });
            }).catch(function (error) {
                listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '纠错列表加载失败：' + error.message));
            });
        }

        reload();
    }
})();
