/*
 * 用户管理（M3 · admin · #/admin/users）：列表 + 筛选、建号（初始口令、学生必须绑定老师）、
 * 编辑（显示名/角色/所属老师）、启用/禁用、重置密码。不开放注册；账号只由管理员创建。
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

    UI.registerView({
        hash: '#/admin/users',
        title: '用户管理',
        launcherLabel: '用户管理',
        roles: ['admin'],
        mount: function (container) {
            var page = 1;
            var pageSize = 20;
            var role = '';
            var status = '';
            var q = '';
            var listBox = el('div', { class: 'v4-list' });
            var pager = el('div', { class: 'v4-toolbar' });
            var countHint = el('span', { class: 'v4-hint' }, '');

            var searchInput = el('input', { class: 'v4-input', type: 'search', placeholder: '搜索用户名/显示名', maxlength: '40' });
            var roleSelect = el('select', { class: 'v4-select', onchange: function () { role = roleSelect.value; page = 1; reload(); } }, [
                el('option', { value: '' }, '全部角色'),
                el('option', { value: 'admin' }, '管理员'),
                el('option', { value: 'teacher' }, '教师'),
                el('option', { value: 'student' }, '学生')
            ]);
            var statusSelect = el('select', { class: 'v4-select', onchange: function () { status = statusSelect.value; page = 1; reload(); } }, [
                el('option', { value: '' }, '全部状态'),
                el('option', { value: 'active' }, '启用'),
                el('option', { value: 'disabled' }, '禁用')
            ]);
            var newBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--primary', onclick: function () { openCreate(); } }, '新建用户');

            container.appendChild(el('div', { class: 'v4-toolbar' }, [
                el('div', { class: 'v4-toolbar-left' }, [searchInput, roleSelect, statusSelect, countHint]),
                el('div', { class: 'v4-toolbar-right' }, [
                    el('button', { type: 'button', class: 'v4-btn', onclick: function () { q = searchInput.value.trim(); page = 1; reload(); } }, '搜索'),
                    newBtn
                ])
            ]));
            container.appendChild(el('div', { class: 'v4-card' }, [listBox, pager]));

            function reload() { void loadList(); }

            function loadList() {
                listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
                var url = '/users?page=' + page + '&pageSize=' + pageSize +
                    (role ? '&role=' + encodeURIComponent(role) : '') +
                    (status ? '&status=' + encodeURIComponent(status) : '') +
                    (q ? '&q=' + encodeURIComponent(q) : '');
                api(url).then(function (res) {
                    if (!res.ok || !res.json || res.json.ok !== true) {
                        listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '用户列表加载失败')));
                        return;
                    }
                    renderList(res.json.data);
                }).catch(function (error) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '用户列表加载失败：' + error.message));
                });
            }

            function renderList(data) {
                var total = data.total || 0;
                var pages = Math.max(1, Math.ceil(total / pageSize));
                countHint.textContent = '共 ' + total + ' 人';
                listBox.replaceChildren();
                if (!data.items || data.items.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '没有符合条件的用户'));
                }
                (data.items || []).forEach(function (user) {
                    var extra = [];
                    if (user.role === 'student') extra.push('老师：' + (user.teacherName || '未绑定'));
                    if (user.role === 'teacher') extra.push('学生 ' + (user.studentCount || 0) + ' 人 · 学生可见答案：' + (user.studentAnswerAccess ? '开' : '关'));
                    var row = el('div', { class: 'v4-row' }, [
                        el('div', { class: 'v4-row-head' }, [
                            el('span', { class: 'v4-row-title', text: user.username }),
                            el('span', { class: 'v4-badge v4-badge--' + (user.status === 'active' ? 'processed' : 'rejected') }, STATUS_LABEL[user.status] || user.status),
                            el('span', { class: 'v4-hint', text: (user.displayName || '') + ' · ' + (ROLE_LABEL[user.role] || user.role) + ' · ' + user.id + ' · 最近登录 ' + fmtTime(user.lastLoginAt) }),
                            el('span', { class: 'v4-row-actions' }, [
                                el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { openEdit(user); } }, '编辑'),
                                el('button', {
                                    type: 'button', class: 'v4-btn v4-btn--sm' + (user.status === 'active' ? ' v4-btn--danger' : ''),
                                    onclick: function () { toggleStatus(user); }
                                }, user.status === 'active' ? '禁用' : '启用'),
                                el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { openResetPassword(user); } }, '重置密码')
                            ])
                        ]),
                        extra.length ? el('div', { class: 'v4-row-note v4-hint', text: extra.join(' · ') }) : null
                    ]);
                    listBox.appendChild(row);
                });

                pager.replaceChildren();
                pager.appendChild(el('div', { class: 'v4-toolbar-left' }, [
                    el('span', { class: 'v4-hint', text: '第 ' + page + ' / ' + pages + ' 页' })
                ]));
                pager.appendChild(el('div', { class: 'v4-toolbar-right' }, [
                    el('button', { type: 'button', class: 'v4-btn v4-btn--sm', disabled: page <= 1, onclick: function () { page -= 1; reload(); } }, '上一页'),
                    el('button', { type: 'button', class: 'v4-btn v4-btn--sm', disabled: page >= pages, onclick: function () { page += 1; reload(); } }, '下一页')
                ]));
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
                var displayInput = el('input', { class: 'v4-input', type: 'text', placeholder: '显示姓名', maxlength: '32' });
                var roleSel = el('select', { class: 'v4-select' }, [
                    el('option', { value: 'teacher' }, '教师'),
                    el('option', { value: 'student' }, '学生'),
                    el('option', { value: 'admin' }, '管理员')
                ]);
                var teacherSel = el('select', { class: 'v4-select' });
                var pwInput = el('input', { class: 'v4-input', type: 'text', placeholder: '初始口令（≥10 位，含字母和数字）', maxlength: '64' });
                var teacherRow = el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '所属老师（学生必选）'), teacherSel]);
                teacherRow.hidden = true;
                roleSel.addEventListener('change', function () { teacherRow.hidden = roleSel.value !== 'student'; });
                void teacherOptions(teacherSel);

                UI.modal({
                    title: '新建用户',
                    content: [
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '用户名'), usernameInput]),
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '显示姓名'), displayInput]),
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '角色'), roleSel]),
                        teacherRow,
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '初始口令'), pwInput]),
                        el('p', { class: 'v4-hint' }, '账号创建后首次登录会被要求修改密码。')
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

            function openEdit(user) {
                var displayInput = el('input', { class: 'v4-input', type: 'text', value: user.displayName || '', maxlength: '32' });
                var roleSel = el('select', { class: 'v4-select' }, Object.keys(ROLE_LABEL).map(function (key) {
                    var opt = el('option', { value: key }, ROLE_LABEL[key]);
                    if (key === user.role) opt.selected = true;
                    return opt;
                }));
                var teacherSel = el('select', { class: 'v4-select' });
                var teacherRow = el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '所属老师'), teacherSel]);
                teacherRow.hidden = user.role !== 'student';
                roleSel.addEventListener('change', function () { teacherRow.hidden = roleSel.value !== 'student'; });
                teacherOptions(teacherSel).then(function () { if (user.teacherId) teacherSel.value = user.teacherId; });

                UI.modal({
                    title: '编辑用户 · ' + user.username,
                    content: [
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '显示姓名'), displayInput]),
                        el('div', { class: 'v4-form-row' }, [el('label', { class: 'v4-label' }, '角色'), roleSel]),
                        teacherRow,
                        el('p', { class: 'v4-hint' }, '改角色会立即使该用户的所有会话失效；不能降级最后一个启用的管理员。')
                    ],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '保存', primary: true,
                            onClick: function (close, button) {
                                var body = { displayName: displayInput.value.trim(), role: roleSel.value };
                                if (roleSel.value === 'student') body.teacherId = teacherSel.value;
                                button.disabled = true;
                                api('/users/' + encodeURIComponent(user.id), { method: 'PATCH', body: body }).then(function (res) {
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

            function toggleStatus(user) {
                var next = user.status === 'active' ? 'disabled' : 'active';
                var message = next === 'disabled'
                    ? '禁用后该用户将立即被踢下线，且无法登录。确定禁用 ' + user.username + ' 吗？'
                    : '确定启用 ' + user.username + ' 吗？';
                UI.confirm(message, { danger: next === 'disabled', okLabel: next === 'disabled' ? '禁用' : '启用' }).then(function (yes) {
                    if (!yes) return;
                    api('/users/' + encodeURIComponent(user.id) + '/status', { method: 'POST', body: { status: next } }).then(function (res) {
                        if (!res.ok || !res.json || res.json.ok !== true) { toast(UI.errorMessage(res, '操作失败'), 'error'); return; }
                        toast('已' + (next === 'disabled' ? '禁用' : '启用') + ' ' + user.username, 'success');
                        reload();
                    });
                });
            }

            function openResetPassword(user) {
                var pwInput = el('input', { class: 'v4-input', type: 'text', placeholder: '新口令（≥10 位，含字母和数字）', maxlength: '64' });
                UI.modal({
                    title: '重置密码 · ' + user.username,
                    content: [
                        pwInput,
                        el('p', { class: 'v4-hint' }, '重置后该用户所有会话立即失效，下次登录须先修改密码。')
                    ],
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: '重置', danger: true,
                            onClick: function (close, button) {
                                button.disabled = true;
                                api('/users/' + encodeURIComponent(user.id) + '/reset-password', { method: 'POST', body: { newPassword: pwInput.value } }).then(function (res) {
                                    button.disabled = false;
                                    if (!res.ok) { toast(UI.errorMessage(res, '重置失败'), 'error'); return; }
                                    toast('已重置 ' + user.username + ' 的密码', 'success');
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
})();
