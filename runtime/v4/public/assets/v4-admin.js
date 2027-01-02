/*
 * 管理视图（M3→M7 重排）：
 *   #/admin/users  用户管理：概览 / 筛选（分区对齐）/ 表格列表 / 统一分页
 *   #/admin/system 系统管理：概览分组 / 索引操作 / 审计筛选 + 表格 + 分页
 * 仅 admin（策略兜底）。所有用户文本 textContent 渲染。
 */
(function () {
    'use strict';
    var UI = window.PB4UI;
    if (!UI) return;
    var el = UI.el;
    var api = UI.api;
    var toast = UI.toast;

    var ROLE_LABEL = { admin: '管理员', teacher: '教师', student: '学生' };
    var STATUS_LABEL = { active: '启用', disabled: '禁用' };

    function fmtTime(iso) {
        if (!iso) return '—';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleString('zh-CN', { hour12: false });
    }

    function field(label, control) {
        return el('label', { class: 'v4-field' }, [el('span', { class: 'v4-field-label', text: label }), control]);
    }

    function cardHead(title, hint) {
        return el('div', { class: 'v4-card-head' }, [
            el('h3', { class: 'v4-section-title', text: title || '' }),
            hint ? el('span', { class: 'v4-hint', text: hint }) : null
        ]);
    }

    function stat(label, value, sub) {
        return el('div', { class: 'v4-stat' }, [
            el('div', { class: 'v4-stat-label', text: label }),
            el('div', { class: 'v4-stat-value', text: String(value) }),
            sub ? el('div', { class: 'v4-stat-sub', text: sub }) : null
        ]);
    }

    /* ------------------------------------------------------------------ 用户管理 */

    UI.registerView({
        hash: '#/admin/users',
        title: '用户管理',
        subtitle: '账号创建、角色与状态维护（账号只能由管理员创建）',
        launcherLabel: '用户管理',
        roles: ['admin'],
        mount: function (container) {
            var page = 1;
            var pageSize = 20;
            var role = '';
            var status = '';
            var q = '';
            var overviewBox = el('div', { class: 'v4-stat-grid v4-stat-grid--compact' }, stat('用户总数', '—'));
            var countHint = el('span', { class: 'v4-hint' }, '');
            var listBox = el('div', { class: 'v4-table-wrap' });
            var pagerBox = el('div', { class: 'v4-pager-wrap' });

            var searchInput = el('input', {
                class: 'v4-input', type: 'search', placeholder: '搜索用户名 / 显示姓名', maxlength: '40',
                onkeydown: function (event) { if (event.key === 'Enter') doSearch(); }
            });
            var roleSelect = el('select', { class: 'v4-select' }, [
                el('option', { value: '' }, '全部角色'),
                el('option', { value: 'admin' }, '管理员'),
                el('option', { value: 'teacher' }, '教师'),
                el('option', { value: 'student' }, '学生')
            ]);
            var statusSelect = el('select', { class: 'v4-select' }, [
                el('option', { value: '' }, '全部状态'),
                el('option', { value: 'active' }, '启用'),
                el('option', { value: 'disabled' }, '禁用')
            ]);

            function doSearch() {
                q = searchInput.value.trim();
                role = roleSelect.value;
                status = statusSelect.value;
                page = 1;
                reload();
            }
            function doReset() {
                searchInput.value = '';
                roleSelect.value = '';
                statusSelect.value = '';
                doSearch();
            }

            container.appendChild(el('section', { class: 'v4-card' }, [
                cardHead('用户概览', '数据来自 /admin/overview，操作后自动刷新'),
                overviewBox
            ]));

            container.appendChild(el('section', { class: 'v4-card' }, [
                cardHead('筛选与操作', '按条件查找；新建用户后首次登录须改密'),
                el('div', { class: 'v4-filter-grid v4-filter-grid--3' }, [
                    field('关键词', searchInput),
                    field('角色', roleSelect),
                    field('状态', statusSelect)
                ]),
                el('div', { class: 'v4-form-actions' }, [
                    el('button', { type: 'button', class: 'v4-btn', onclick: doReset }, '重置'),
                    el('button', { type: 'button', class: 'v4-btn', onclick: doSearch }, '查询'),
                    el('button', { type: 'button', class: 'v4-btn v4-btn--primary', onclick: function () { openCreate(); } }, '＋ 新建用户')
                ])
            ]));

            container.appendChild(el('section', { class: 'v4-card' }, [
                el('div', { class: 'v4-card-head' }, [
                    el('h3', { class: 'v4-section-title' }, '用户列表'),
                    countHint
                ]),
                listBox,
                pagerBox
            ]));

            function reload() {
                loadOverview();
                loadList();
            }

            function loadOverview() {
                api('/admin/overview').then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) return;
                    var u = (res.json.data || {}).users || {};
                    var by = u.byRole || {};
                    overviewBox.replaceChildren(
                        stat('用户总数', u.total == null ? '—' : u.total, '启用 ' + (u.active == null ? '—' : u.active) + ' · 停用 ' + (u.disabled == null ? '—' : u.disabled)),
                        stat('管理员', by.admin == null ? '—' : by.admin, '仅管理员可管理账号'),
                        stat('教师', by.teacher == null ? '—' : by.teacher, '组卷 / 下载 / 发布'),
                        stat('学生', by.student == null ? '—' : by.student, '仅看已发布试卷')
                    );
                }).catch(function () { /* 概览失败不影响列表 */ });
            }

            function loadList() {
                listBox.replaceChildren(el('p', { class: 'v4-hint v4-table-empty', text: '加载中…' }));
                pagerBox.replaceChildren();
                var url = '/users?page=' + page + '&pageSize=' + pageSize +
                    (role ? '&role=' + encodeURIComponent(role) : '') +
                    (status ? '&status=' + encodeURIComponent(status) : '') +
                    (q ? '&q=' + encodeURIComponent(q) : '');
                api(url).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error v4-table-empty', text: UI.errorMessage(res, '用户列表加载失败') }));
                        return;
                    }
                    renderList(res.json.data || {});
                }).catch(function (error) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error v4-table-empty', text: '用户列表加载失败：' + error.message }));
                });
            }

            function roleCell(u) {
                return el('span', { class: 'v4-badge v4-badge--neutral', text: ROLE_LABEL[u.role] || u.role });
            }
            function detailText(u) {
                if (u.role === 'student') return '老师：' + (u.teacherName || '未绑定');
                if (u.role === 'teacher') return '学生 ' + (u.studentCount || 0) + ' 人 · 学生可见答案：' + (u.studentAnswerAccess ? '开' : '关');
                return '—';
            }

            function renderList(data) {
                var total = Number(data.total) || 0;
                var pages = Math.max(1, Math.ceil(total / pageSize));
                if (page > pages) { page = pages; loadList(); return; }
                countHint.textContent = '共 ' + total + ' 人';
                listBox.replaceChildren();
                var items = data.items || [];
                if (items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty v4-table-empty', text: '没有符合条件的用户' }));
                } else {
                    var tbody = el('tbody');
                    items.forEach(function (u) {
                        var roleBadge = el('span', { class: 'v4-badge v4-badge--neutral', text: ROLE_LABEL[u.role] || u.role });
                        var statusBadge = el('span', { class: 'v4-badge v4-badge--' + (u.status === 'active' ? 'processed' : 'rejected'), text: STATUS_LABEL[u.status] || u.status });
                        var actions = el('div', { class: 'v4-row-actions' }, [
                            el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { openEdit(u); } }, '编辑'),
                            el('button', {
                                type: 'button', class: 'v4-btn v4-btn--sm' + (u.status === 'active' ? ' v4-btn--danger' : ''),
                                onclick: function () { toggleStatus(u); }
                            }, u.status === 'active' ? '禁用' : '启用'),
                            el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { openResetPassword(u); } }, '重置密码')
                        ]);
                        tbody.appendChild(el('tr', {}, [
                            el('td', { class: 'v4-cell-nowrap' }, el('strong', { text: u.username })),
                            el('td', { class: 'v4-cell-wrap', text: u.displayName || '—' }),
                            el('td', { class: 'v4-cell-nowrap' }, roleBadge),
                            el('td', { class: 'v4-cell-nowrap' }, statusBadge),
                            el('td', { class: 'v4-cell-wrap v4-cell-dim', text: detailText(u) }),
                            el('td', { class: 'v4-cell-nowrap v4-cell-dim', text: fmtTime(u.lastLoginAt) }),
                            el('td', { class: 'v4-cell-actions' }, actions)
                        ]));
                    });
                    listBox.appendChild(el('table', { class: 'v4-table v4-table--fixed v4-table--users' }, [
                        el('colgroup', {}, [
                            el('col', { style: 'width:14%' }), el('col', { style: 'width:11%' }),
                            el('col', { style: 'width:8%' }), el('col', { style: 'width:8%' }),
                            el('col', { style: 'width:25%' }), el('col', { style: 'width:15%' }),
                            el('col', { style: 'width:19%' })
                        ]),
                        el('thead', {}, el('tr', {}, [
                            el('th', {}, '用户名'), el('th', {}, '显示姓名'), el('th', {}, '角色'), el('th', {}, '状态'),
                            el('th', {}, '归属 / 明细'), el('th', {}, '最近登录'), el('th', {}, '操作')
                        ])),
                        tbody
                    ]));
                }
                pagerBox.replaceChildren(UI.pager({
                    page: page, pageSize: pageSize, total: total, pages: pages,
                    sizes: [10, 20, 50, 100],
                    onPage: function (p) { page = p; loadList(); },
                    onSize: function (sz) { pageSize = sz; page = 1; loadList(); }
                }));
            }

            function teacherOptions(select) {
                return api('/users?role=teacher&page=1&pageSize=50').then(function (res) {
                    select.replaceChildren(el('option', { value: '' }, '（选择老师）'));
                    var items = (res.ok && res.json && res.json.data && res.json.data.items) || [];
                    items.forEach(function (t) {
                        select.appendChild(el('option', { value: t.id }, t.displayName + '（' + t.username + '）'));
                    });
                });
            }

            function openCreate() {
                var usernameInput = el('input', { class: 'v4-input', type: 'text', placeholder: '3–32 位字母/数字/下划线/点', maxlength: '32' });
                var displayInput = el('input', { class: 'v4-input', type: 'text', placeholder: '显示姓名' });
                var roleSel = el('select', { class: 'v4-select' }, [
                    el('option', { value: 'teacher' }, '教师'),
                    el('option', { value: 'student' }, '学生'),
                    el('option', { value: 'admin' }, '管理员')
                ]);
                var teacherSel = el('select', { class: 'v4-select' });
                var pwInput = el('input', { class: 'v4-input', type: 'text', placeholder: '初始口令（≥10 位，含字母和数字）', maxlength: '64' });
                var teacherField = field('所属老师（学生必选）', teacherSel);
                teacherField.hidden = true;
                roleSel.addEventListener('change', function () { teacherField.hidden = roleSel.value !== 'student'; });
                void teacherOptions(teacherSel);

                UI.modal({
                    title: '新建用户',
                    content: [
                        el('div', { class: 'v4-form-grid' }, [
                            field('用户名', usernameInput), field('显示姓名', displayInput),
                            field('角色', roleSel), teacherField,
                            el('div', { class: 'v4-field v4-field--full' }, [el('span', { class: 'v4-field-label', text: '初始口令' }), pwInput])
                        ]),
                        el('p', { class: 'v4-hint', text: '账号创建后首次登录会被要求修改密码。角色互斥：管理员 / 教师 / 学生 三种角色只能选一。' })
                    ],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '创建', primary: true,
                            onClick: function (close, button) {
                                var body = {
                                    username: usernameInput.value.trim(),
                                    displayName: displayInput.value.trim(),
                                    role: roleSel.value,
                                    initialPassword: pwInput.value
                                };
                                if (body.role === 'student') body.teacherId = teacherSel.value;
                                button.disabled = true;
                                api('/users', { method: 'POST', body: body }).then(function (res) {
                                    button.disabled = false;
                                    if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '创建失败'), 'error'); return; }
                                    toast('已创建用户 ' + res.json.data.username, 'success');
                                    close();
                                    reload();
                                });
                            }
                        }
                    ]
                });
            }

            function openEdit(u) {
                var displayInput = el('input', { class: 'v4-input', type: 'text', value: u.displayName || '', maxlength: '32' });
                var roleSel = el('select', { class: 'v4-select' }, Object.keys(ROLE_LABEL).map(function (key) {
                    var opt = el('option', { value: key }, ROLE_LABEL[key]);
                    if (key === u.role) opt.selected = true;
                    return opt;
                }));
                var teacherSel = el('select', { class: 'v4-select' });
                var teacherField = field('所属老师', teacherSel);
                teacherField.hidden = u.role !== 'student';
                roleSel.addEventListener('change', function () { teacherField.hidden = roleSel.value !== 'student'; });
                teacherOptions(teacherSel).then(function () { if (u.teacherId) teacherSel.value = u.teacherId; });

                UI.modal({
                    title: '编辑用户 · ' + u.username,
                    content: [
                        el('div', { class: 'v4-form-grid' }, [
                            field('显示姓名', displayInput), field('角色', roleSel), teacherField
                        ]),
                        el('p', { class: 'v4-hint', text: '改角色会立即使该用户的所有会话失效；不能降级最后一个启用的管理员。' })
                    ],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '保存', primary: true,
                            onClick: function (close, button) {
                                var body = { displayName: displayInput.value.trim(), role: roleSel.value };
                                if (roleSel.value === 'student') body.teacherId = teacherSel.value;
                                button.disabled = true;
                                api('/users/' + encodeURIComponent(u.id), { method: 'PATCH', body: body }).then(function (res) {
                                    button.disabled = false;
                                    if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '保存失败'), 'error'); return; }
                                    toast('已保存', 'success');
                                    close();
                                    reload();
                                });
                            }
                        }
                    ]
                });
            }

            function toggleStatus(u) {
                var next = u.status === 'active' ? 'disabled' : 'active';
                var message = next === 'disabled'
                    ? '禁用后该用户将立即被踢下线，且无法登录。确定禁用 ' + u.username + ' 吗？'
                    : '确定启用 ' + u.username + ' 吗？';
                UI.confirm(message, { danger: next === 'disabled', okLabel: next === 'disabled' ? '禁用' : '启用' }).then(function (yes) {
                    if (!yes) return;
                    api('/users/' + encodeURIComponent(u.id) + '/status', { method: 'POST', body: { status: next } }).then(function (res) {
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '操作失败'), 'error'); return; }
                        toast('已' + (next === 'disabled' ? '禁用' : '启用') + ' ' + u.username, 'success');
                        reload();
                    });
                });
            }

            function openResetPassword(u) {
                var pwInput = el('input', { class: 'v4-input', type: 'text', placeholder: '新口令（≥10 位，含字母和数字）', maxlength: '64' });
                UI.modal({
                    title: '重置密码 · ' + u.username,
                    content: [
                        field('新口令', pwInput),
                        el('p', { class: 'v4-hint', text: '重置后该用户所有会话立即失效，下次登录须先修改密码。' })
                    ],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '重置', danger: true,
                            onClick: function (close, button) {
                                button.disabled = true;
                                api('/users/' + encodeURIComponent(u.id) + '/reset-password', { method: 'POST', body: { newPassword: pwInput.value } }).then(function (res) {
                                    button.disabled = false;
                                    if (!res.ok) { toast(UI.errorMessage(res, '重置失败'), 'error'); return; }
                                    toast('已重置 ' + u.username + ' 的密码', 'success');
                                    close();
                                    reload();
                                });
                            }
                        }
                    ]
                });
            }

            reload();
        }
    });

    /* ------------------------------------------------------------------ 系统管理 */

    UI.registerView({
        hash: '#/admin/system',
        title: '系统管理',
        subtitle: '题库概览、索引维护与审计查询',
        launcherLabel: '系统管理',
        roles: ['admin'],
        mount: function (container) {
            var qBox = el('div', { class: 'v4-stat-grid v4-stat-grid--compact' });
            var cBox = el('div', { class: 'v4-stat-grid v4-stat-grid--compact' });
            var pBox = el('div', { class: 'v4-stat-grid v4-stat-grid--compact' });
            var indexLine = el('div', { class: 'v4-index-line', text: '索引状态加载中…' });
            var reconcileBtn = el('button', { type: 'button', class: 'v4-btn' }, '核对索引（reconcile）');
            var reindexBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--danger' }, '全量重建（full）');

            var actorInput = el('input', { class: 'v4-input', type: 'text', placeholder: '用户 ID 或角色（admin/teacher/student）', maxlength: '40' });
            var actionInput = el('input', { class: 'v4-input', type: 'text', placeholder: '动作（如 login.success / user.*）', maxlength: '80' });
            var fromInput = el('input', { class: 'v4-input', type: 'date' });
            var toInput = el('input', { class: 'v4-input', type: 'date' });
            var auditWrap = el('div', { class: 'v4-table-wrap' });
            var pagerBox = el('div', { class: 'v4-pager-wrap' });
            var auditState = { page: 1, pageSize: 50, total: 0 };

            container.appendChild(el('section', { class: 'v4-card' }, [
                cardHead('概览', '题库 / 协作 / 试卷三组指标'),
                el('div', { class: 'v4-stat-groups' }, [
                    el('div', { class: 'v4-stat-group' }, [el('div', { class: 'v4-stat-group-title' }, '题库'), qBox]),
                    el('div', { class: 'v4-stat-group' }, [el('div', { class: 'v4-stat-group-title' }, '协作'), cBox]),
                    el('div', { class: 'v4-stat-group' }, [el('div', { class: 'v4-stat-group-title' }, '试卷'), pBox])
                ]),
                indexLine,
                el('div', { class: 'v4-action-line' }, [reconcileBtn, reindexBtn])
            ]));

            container.appendChild(el('section', { class: 'v4-card' }, [
                cardHead('审计日志', '默认最近 30 天；筛选后点查询'),
                el('div', { class: 'v4-filter-grid v4-filter-grid--4' }, [
                    field('用户 / 角色', actorInput), field('动作', actionInput),
                    field('起始日期', fromInput), field('结束日期', toInput)
                ]),
                el('div', { class: 'v4-form-actions' }, [
                    el('button', { type: 'button', class: 'v4-btn', onclick: function () { actorInput.value = ''; actionInput.value = ''; fromInput.value = ''; toInput.value = ''; auditState.page = 1; loadAudit(); } }, '重置'),
                    el('button', { type: 'button', class: 'v4-btn v4-btn--primary', onclick: function () { auditState.page = 1; loadAudit(); } }, '查询')
                ]),
                auditWrap,
                pagerBox
            ]));

            function fmtBrief(iso) {
                if (!iso) return '—';
                var d = new Date(iso);
                return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
            }

            function renderOverview(data) {
                var q = data.questions || {};
                var u = data.users || {};
                var s = data.submissions || {};
                var c = data.corrections || {};
                var p = data.papers || {};
                qBox.replaceChildren(
                    stat('题目总数', q.count == null ? '—' : q.count, q.indexReady ? '索引就绪' : '索引未就绪'),
                    stat('检索索引', q.gramsReady ? '就绪' : (q.indexReady ? '构建中' : '未就绪'), '2-gram 倒排'),
                    stat('索引构建时间', (data.index && data.index.builtAt) ? fmtBrief(data.index.builtAt) : '—')
                );
                cBox.replaceChildren(
                    stat('投稿', s.total == null ? '—' : s.total, '待处理 ' + ((s.byStatus && s.byStatus.pending) == null ? '—' : s.byStatus.pending)),
                    stat('纠错', c.total == null ? '—' : c.total, '待处理 ' + ((c.byStatus && c.byStatus.open) == null ? '—' : c.byStatus.open)),
                    stat('用户', u.total == null ? '—' : u.total, '启用 ' + (u.active == null ? '—' : u.active) + ' · 教师 ' + ((u.byRole && u.byRole.teacher) == null ? '—' : u.byRole.teacher) + ' · 学生 ' + ((u.byRole && u.byRole.student) == null ? '—' : u.byRole.student))
                );
                pBox.replaceChildren(
                    stat('试卷', p.papers == null ? '—' : p.papers, '已发布 ' + (p.published == null ? '—' : p.published)),
                    stat('文件夹', p.folders == null ? '—' : p.folders, '精品卷目录')
                );
                var idx = data.index || {};
                indexLine.textContent = '索引：' + (q.indexReady ? '就绪' : '未就绪')
                    + ' · 上次构建 ' + fmtBrief(idx.builtAt)
                    + ' · 上次核对 ' + fmtBrief(idx.lastReconcileAt)
                    + (idx.lastReconcile ? '（+' + (idx.lastReconcile.added == null ? 0 : idx.lastReconcile.added) + ' / ~' + (idx.lastReconcile.updated == null ? 0 : idx.lastReconcile.updated) + ' / -' + (idx.lastReconcile.removed == null ? 0 : idx.lastReconcile.removed) + '，' + (idx.lastReconcile.ms == null ? 0 : idx.lastReconcile.ms) + 'ms）' : '');
            }

            function loadOverview() {
                api('/admin/overview').then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        indexLine.textContent = '概览加载失败：' + UI.errorMessage(res, '');
                        return;
                    }
                    renderOverview(res.json.data || {});
                }).catch(function (error) {
                    indexLine.textContent = '概览加载失败：' + error.message;
                });
            }

            function runReindex(mode) {
                var isFull = mode === 'full';
                var message = isFull
                    ? '全量重建会重新扫描全部题目并重算索引（题量大时可能需要数十秒，期间列表接口仍可用）。确定继续吗？'
                    : '核对索引：只处理外部改动（新增/修改/删除）的题目，通常很快。确定继续吗？';
                UI.confirm(message, { danger: isFull, okLabel: isFull ? '全量重建' : '核对索引' }).then(function (yes) {
                    if (!yes) return;
                    var btn = isFull ? reindexBtn : reconcileBtn;
                    btn.disabled = true;
                    var label = btn.textContent;
                    btn.textContent = '处理中…';
                    api('/admin/reindex', { method: 'POST', body: { mode: mode } }).then(function (res) {
                        btn.disabled = false;
                        btn.textContent = label;
                        if (!res.ok || !res.json || res.json.ok !== true) {
                            toast(UI.errorMessage(res, '重建失败'), 'error');
                            return;
                        }
                        var d = res.json.data || {};
                        var summary = isFull
                            ? '全量重建完成：' + (d.count == null ? '?' : d.count) + ' 题，' + (d.ms == null ? '?' : d.ms) + ' ms'
                            : '核对完成：新增 ' + (d.added == null ? 0 : d.added) + ' · 更新 ' + (d.updated == null ? 0 : d.updated) + ' · 删除 ' + (d.removed == null ? 0 : d.removed) + '，' + (d.ms == null ? '?' : d.ms) + ' ms';
                        toast(summary, 'success');
                        loadOverview();
                    }).catch(function (error) {
                        btn.disabled = false;
                        btn.textContent = label;
                        toast(String(error.message || error), 'error');
                    });
                });
            }
            reconcileBtn.addEventListener('click', function () { runReindex('reconcile'); });
            reindexBtn.addEventListener('click', function () { runReindex('full'); });

            function renderAudit(data) {
                auditState.total = Number(data.total) || 0;
                auditWrap.replaceChildren();
                var items = data.items || [];
                if (items.length === 0) {
                    auditWrap.appendChild(el('p', { class: 'v4-empty v4-table-empty', text: '没有符合条件的审计记录。' }));
                } else {
                    var rows = items.map(function (item) {
                        return el('tr', {}, [
                            el('td', { class: 'v4-cell-nowrap', text: fmtBrief(item.at) }),
                            el('td', { class: 'v4-cell-nowrap', text: (item.actorRole || '—') + (item.actorId ? ' · ' + item.actorId : '') }),
                            el('td', { class: 'v4-cell-nowrap', text: item.action || '' }),
                            el('td', { class: 'v4-cell-wrap', text: item.targetType ? item.targetType + (item.targetId ? ' · ' + item.targetId : '') : '—' }),
                            el('td', { class: 'v4-cell-nowrap', text: item.result || '' }),
                            el('td', { class: 'v4-cell-wrap', text: item.summary || '' })
                        ]);
                    });
                    auditWrap.appendChild(el('table', { class: 'v4-table v4-table--fixed v4-table--audit' }, [
                        el('colgroup', {}, [
                            el('col', { style: 'width:15%' }), el('col', { style: 'width:13%' }),
                            el('col', { style: 'width:15%' }), el('col', { style: 'width:15%' }),
                            el('col', { style: 'width:7%' }), el('col', { style: 'width:35%' })
                        ]),
                        el('thead', {}, el('tr', {}, [
                            el('th', {}, '时间'), el('th', {}, '用户'), el('th', {}, '动作'),
                            el('th', {}, '目标'), el('th', {}, '结果'), el('th', {}, '摘要')
                        ])),
                        el('tbody', {}, rows)
                    ]));
                }
                var pages = Math.max(1, Math.ceil(auditState.total / auditState.pageSize));
                pagerBox.replaceChildren(UI.pager({
                    page: auditState.page, pageSize: auditState.pageSize, total: auditState.total, pages: pages,
                    sizes: [20, 50, 100],
                    onPage: function (p) { auditState.page = p; loadAudit(); },
                    onSize: function (sz) { auditState.pageSize = sz; auditState.page = 1; loadAudit(); }
                }));
            }

            function loadAudit() {
                auditWrap.replaceChildren(el('p', { class: 'v4-hint v4-table-empty', text: '加载中…' }));
                pagerBox.replaceChildren();
                var params = ['page=' + auditState.page, 'pageSize=' + auditState.pageSize];
                var actor = actorInput.value.trim();
                var action = actionInput.value.trim();
                var from = fromInput.value.trim();
                var to = toInput.value.trim();
                if (actor) params.push('actor=' + encodeURIComponent(actor));
                if (action) params.push('action=' + encodeURIComponent(action));
                if (from) params.push('from=' + encodeURIComponent(from));
                if (to) params.push('to=' + encodeURIComponent(to));
                api('/admin/audit?' + params.join('&')).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        auditWrap.replaceChildren(el('p', { class: 'v4-text v4-text--error v4-table-empty', text: '审计加载失败：' + UI.errorMessage(res, '') }));
                        return;
                    }
                    renderAudit(res.json.data || {});
                }).catch(function (error) {
                    auditWrap.replaceChildren(el('p', { class: 'v4-text v4-text--error v4-table-empty', text: '审计加载失败：' + error.message }));
                });
            }

            loadOverview();
            loadAudit();
        }
    });
})();
