/*
 * 试卷发布 / 学生我的试卷（M4→M7 融合）：
 *   - 教师/管理员「发布」主入口在 v3 试卷详情操作行（window.__pb4PublishBtnHtml 由 app.js 钩子调用）；
 *     同时保留 #/papers-publish 管理总览视图（用同一发布弹窗）
 *   - 学生「我的试卷」直接挂在学生首页 .home-single 内（问候/词/时钟下方，无统计卡）
 *   - 题目显示与导出继续用 v3 原生题卡/详情组件，本文件不渲染题卡
 */
(function () {
    'use strict';
    var UI = window.PB4UI;
    if (!UI) return;
    var el = UI.el;
    var api = UI.api;
    var toast = UI.toast;

    var OVERRIDE_LABEL = { inherit: '跟随统一开关', allow: '允许查看答案', deny: '禁止查看答案' };

    function fmtTime(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleString('zh-CN', { hour12: false });
    }

    function roleOf() {
        return (UI.state.user && UI.state.user.role) || '';
    }

    function loadTree() {
        return fetch('/physics-bank-v2/papers', { credentials: 'same-origin' }).then(function (res) { return res.json(); });
    }

    function folderPathOf(nodes, node) {
        var byId = {};
        (nodes || []).forEach(function (n) { byId[n.id] = n; });
        var parts = [];
        var cur = node ? node.parent : null;
        var guard = 0;
        while (cur && guard < 32) {
            var folder = byId[cur];
            if (!folder) break;
            if (folder.name) parts.unshift(String(folder.name));
            cur = folder.parent || null;
            guard += 1;
        }
        return parts.join(' / ');
    }

    function loadCandidates(role) {
        if (role === 'teacher') {
            return api('/teacher/profile').then(function (res) {
                if (res.status === 200 && res.json && res.json.ok === true) return (res.json.data.students || []);
                return [];
            });
        }
        return api('/users?role=student&page=1&pageSize=50').then(function (res) {
            if (res.status === 200 && res.json && res.json.ok === true) return (res.json.data.items || []);
            return [];
        });
    }

    /* ------------------------------------------------------------------ 发布弹窗（共用） */

    function openPublishDialog(node, options) {
        var opts = options || {};
        var onDone = typeof opts.onDone === 'function' ? opts.onDone : function () {};
        var role = roleOf();
        var cur = node.publish || {};
        var isPublished = Boolean(node.publish && node.publish.status === 'published');
        var audience = isPublished
            ? (cur.audience === 'student_ids' ? 'student_ids' : (role === 'teacher' ? 'my_students' : 'student_ids'))
            : (role === 'teacher' ? 'my_students' : 'student_ids');
        var override = isPublished ? (cur.answerOverride || 'inherit') : 'inherit';
        var selected = {};
        (isPublished && Array.isArray(cur.studentIds) ? cur.studentIds : []).forEach(function (id) { selected[id] = true; });
        var candidates = [];

        var studentsBox = el('div', { class: 'v4-check-list' }, el('span', { class: 'v4-hint' }, '加载学生名单…'));
        var radioName = 'v4-pub-aud-' + Math.random().toString(36).slice(2, 8);
        function radio(value, label) {
            var input = el('input', { type: 'radio', name: radioName, value: value });
            input.checked = audience === value;
            input.addEventListener('change', function () { if (input.checked) { audience = value; refreshStudentsBox(); } });
            return el('label', { class: 'v4-radio' }, [input, el('span', { text: label })]);
        }
        var overrideSel = el('select', { class: 'v4-select', onchange: function () { override = overrideSel.value; } }, Object.keys(OVERRIDE_LABEL).map(function (key) {
            var opt = el('option', { value: key }, OVERRIDE_LABEL[key]);
            if (key === override) opt.selected = true;
            return opt;
        }));

        function refreshStudentsBox() {
            studentsBox.replaceChildren();
            if (audience !== 'student_ids') {
                studentsBox.appendChild(el('span', { class: 'v4-hint' }, role === 'teacher' ? '发给发布人名下的全部在读学生（实时名单，新增学生自动可见、禁用即不可见）' : '管理员不能按“我的学生”发布，请指定学生'));
                return;
            }
            if (candidates.length === 0) {
                studentsBox.appendChild(el('span', { class: 'v4-hint' }, '没有可选学生（需先由管理员创建学生并绑定老师）'));
                return;
            }
            candidates.forEach(function (stu) {
                var input = el('input', { type: 'checkbox' });
                input.checked = selected[stu.id] === true;
                input.addEventListener('change', function () { selected[stu.id] = input.checked; });
                var name = stu.displayName || stu.username || stu.id;
                studentsBox.appendChild(el('label', { class: 'v4-check' }, [input, el('span', { text: name + '（' + (stu.username || stu.id) + '）' })]));
            });
        }

        var fields = [
            el('div', { class: 'v4-field' }, [
                el('span', { class: 'v4-field-label' }, '发布范围'),
                el('div', { class: 'v4-radio-line' }, role === 'teacher'
                    ? [radio('my_students', '全部我的学生'), radio('student_ids', '指定学生')]
                    : [radio('student_ids', '指定学生')]),
                studentsBox
            ]),
            el('div', { class: 'v4-field' }, [
                el('span', { class: 'v4-field-label' }, '答案策略（仅影响在线查看，下载 PDF 永远不含答案）'),
                overrideSel
            ]),
            el('p', { class: 'v4-hint' }, '学生端的题目与试卷详情复用题库现有题卡组件；答案是否可见由本设置与老师统一开关决定，修改即时生效。')
        ];

        loadCandidates(role).then(function (list) {
            candidates = list.filter(function (u) { return u && u.status !== 'disabled'; });
            refreshStudentsBox();
        });
        refreshStudentsBox();

        function payloadOf() {
            var payload = { audience: audience, answerOverride: override };
            if (audience === 'student_ids') {
                payload.studentIds = Object.keys(selected).filter(function (id) { return selected[id] === true; });
            }
            return payload;
        }

        function submit(method, successText, close) {
            var payload = payloadOf();
            if (payload.audience === 'student_ids' && payload.studentIds.length === 0) { toast('请至少选择一名学生', 'error'); return; }
            api('/papers/' + encodeURIComponent(node.id) + '/publish', { method: method, body: payload }).then(function (res) {
                if (res.status === 200 && res.json && res.json.ok === true) {
                    close();
                    toast(successText, 'success');
                    onDone();
                } else {
                    toast(UI.errorMessage(res, '操作失败'), 'error');
                }
            });
        }

        function republish(close) {
            var payload = { audience: cur.audience || 'my_students', answerOverride: cur.answerOverride || 'inherit' };
            if (payload.audience === 'student_ids') payload.studentIds = cur.studentIds || [];
            api('/papers/' + encodeURIComponent(node.id) + '/publish', { method: 'POST', body: payload }).then(function (res) {
                if (res.status === 200 && res.json && res.json.ok === true) {
                    close();
                    toast('已更新发布', 'success');
                    onDone();
                } else {
                    toast(UI.errorMessage(res, '更新发布失败'), 'error');
                }
            });
        }

        function unpublish(close) {
            UI.confirm('撤回后学生立即看不到这份试卷（已下载的 PDF 不受影响）。确认撤回？', { title: '撤回发布', okLabel: '撤回', danger: true }).then(function (yes) {
                if (!yes) return;
                api('/papers/' + encodeURIComponent(node.id) + '/unpublish', { method: 'POST', body: {} }).then(function (res) {
                    if (res.status === 200 && res.json && res.json.ok === true) {
                        close();
                        toast('已撤回', 'success');
                        onDone();
                    } else {
                        toast(UI.errorMessage(res, '撤回失败'), 'error');
                    }
                });
            });
        }

        var actions = [{ label: '取消', onClick: function (close) { close(); } }];
        if (isPublished) {
            actions.push({ label: '更新发布', onClick: function (close) { republish(close); } });
            actions.push({ label: '撤回', danger: true, onClick: function (close) { unpublish(close); } });
        }
        actions.push({
            label: isPublished ? '保存设置' : '发布', primary: true,
            onClick: function (close) { submit(isPublished ? 'PATCH' : 'POST', isPublished ? '已更新发布设置' : '已发布', close); }
        });

        UI.modal({
            title: (isPublished ? '发布设置：' : '发布试卷：') + (node.name || '(未命名)'),
            wide: true,
            content: fields,
            actions: actions
        });
    }

    /* ------------------------------------------------------------------ v3 试卷详情：发布按钮钩子 */

    function me() {
        return (window.PB4Auth && window.PB4Auth.user && window.PB4Auth.user()) || {};
    }

    /** 发布按钮状态（M8 归属）：教师只能发布「我的试卷」里的卷；历史本人发布仍可管理；别人发布只读。 */
    function publishButtonState(node) {
        var role = roleOf();
        var user = me();
        if (!node || !node.id || (role !== 'admin' && role !== 'teacher')) return { show: false };
        var pub = node.publish && node.publish.status === 'published' ? node.publish : null;
        if (role === 'admin') {
            return pub
                ? { show: true, kind: 'manage', text: '已发布 · 管理…', title: '修改发布范围 / 答案策略 / 更新发布 / 撤回' }
                : { show: true, kind: 'publish', text: '发布…', title: '发布给学生（我的学生或指定学生）' };
        }
        if (pub) {
            if (pub.publishedBy === user.id) {
                return { show: true, kind: 'manage', text: '已发布 · 管理…', title: '修改发布范围 / 答案策略 / 更新发布 / 撤回' };
            }
            return { show: true, kind: 'readonly', text: '已发布', title: '由 ' + (pub.publishedByName || '其他发布人') + ' 发布，不可修改' };
        }
        if (node._pb4Writable === true) {
            return { show: true, kind: 'publish', text: '发布…', title: '发布给学生（仅限「我的试卷」里的试卷）' };
        }
        return { show: false };
    }

    window.__pb4PublishBtnHtml = function (node) {
        var st = publishButtonState(node);
        if (!st.show) return '';
        if (st.kind === 'readonly') {
            return '<button type="button" class="btn btn--ghost btn--sm v4-publish-btn is-published" disabled title="' + UI.esc(st.title) + '">' + UI.esc(st.text) + '</button>';
        }
        return '<button type="button" class="btn btn--ghost btn--sm v4-publish-btn' + (st.kind === 'manage' ? ' is-published' : '') +
            '" data-pb4-publish="' + UI.esc(node.id) + '" title="' + UI.esc(st.title) + '">' + UI.esc(st.text) + '</button>';
    };

    function refreshPublishButtons(node) {
        var st = publishButtonState(node);
        document.querySelectorAll('[data-pb4-publish]').forEach(function (btn) {
            if (btn.getAttribute('data-pb4-publish') !== node.id) return;
            btn.textContent = st.show ? st.text : '发布…';
            btn.classList.toggle('is-published', st.kind === 'manage');
        });
    }

    window.PB4Papers = { openPublishDialog: openPublishDialog, loadTree: loadTree };

    /* ------------------------------------------------------------------ 试卷收藏（M8，admin/teacher） */
    var paperFavSet = null;

    function applyPaperFavButtons() {
        document.querySelectorAll('[data-fav-paper-toggle]').forEach(function (btn) {
            var id = btn.getAttribute('data-fav-paper-toggle') || '';
            var active = Boolean(paperFavSet && paperFavSet.has(id));
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            var iconOnly = btn.getAttribute('data-fav-icon') === '1';
            btn.textContent = iconOnly ? (active ? '★' : '☆') : (active ? '★ 已收藏' : '☆ 收藏');
            var tip = active ? '取消收藏这份试卷' : '收藏这份试卷（我的收藏 → 试卷收藏）';
            btn.title = tip;
            if (iconOnly) btn.setAttribute('aria-label', active ? '取消收藏' : '收藏试卷');
        });
    }

    function ensurePaperFavs() {
        var role = roleOf();
        if (role !== 'admin' && role !== 'teacher') return Promise.resolve(null);
        return api('/me/paper-favorites?idsOnly=1').then(function (res) {
            if (res.ok && res.json && res.json.ok === true && res.json.data && Array.isArray(res.json.data.ids)) {
                paperFavSet = new Set(res.json.data.ids);
                applyPaperFavButtons();
            }
            return paperFavSet;
        }).catch(function () { return paperFavSet; });
    }

    function notifyPaperFavs(id, active) {
        try {
            document.dispatchEvent(new CustomEvent('pb4:paper-favorites-changed', { detail: { paperId: id, active: active } }));
        } catch (e) { /* ignore */ }
    }

    function togglePaperFav(id) {
        if (!id) return Promise.resolve(false);
        if (!paperFavSet) paperFavSet = new Set();
        var active = paperFavSet.has(id);
        var req = active
            ? api('/me/paper-favorites/' + encodeURIComponent(id), { method: 'DELETE' })
            : api('/me/paper-favorites/' + encodeURIComponent(id), { method: 'PUT' });
        return req.then(function (res) {
            if (!res.ok) { toast(UI.errorMessage(res, '试卷收藏操作失败'), 'error'); return active; }
            if (active) paperFavSet.delete(id); else paperFavSet.add(id);
            applyPaperFavButtons();
            notifyPaperFavs(id, !active);
            toast(active ? '已取消收藏这份试卷' : '已收藏试卷（左下角菜单 → 我的收藏 → 试卷收藏 查看）', 'success');
            return !active;
        }).catch(function () { toast('网络异常，请稍后重试', 'error'); return active; });
    }

    window.PB4PaperFavs = {
        has: function (id) { return Boolean(paperFavSet && paperFavSet.has(id)); },
        refresh: ensurePaperFavs,
        toggle: togglePaperFav
    };

    window.PB4PaperFavBtnHtml = function (node, mode) {
        var role = roleOf();
        if ((role !== 'admin' && role !== 'teacher') || !node || !node.id) return '';
        var active = Boolean(paperFavSet && paperFavSet.has(node.id));
        var tip = active ? '取消收藏这份试卷' : '收藏这份试卷（我的收藏 → 试卷收藏）';
        if (mode === 'icon') {
            return '<button type="button" class="pg-book-fav-btn' + (active ? ' is-active' : '') + '" data-fav-paper-toggle="' + UI.esc(node.id) +
                '" data-fav-icon="1" aria-pressed="' + (active ? 'true' : 'false') + '" aria-label="' + (active ? '取消收藏' : '收藏试卷') + '" title="' +
                UI.esc(tip) + '">' + (active ? '★' : '☆') + '</button>';
        }
        return '<button type="button" class="btn btn--ghost btn--sm v4-fav-paper-btn' + (active ? ' is-active' : '') + '" data-fav-paper-toggle="' + UI.esc(node.id) +
            '" aria-pressed="' + (active ? 'true' : 'false') + '" title="' + UI.esc(tip) + '">' + (active ? '★ 已收藏' : '☆ 收藏') + '</button>';
    };

    document.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-fav-paper-toggle]') : null;
        if (!btn) return;
        event.preventDefault();
        event.stopPropagation();
        togglePaperFav(btn.getAttribute('data-fav-paper-toggle') || '');
    }, true);

    document.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-pb4-publish]') : null;
        if (!btn) return;
        event.preventDefault();
        event.stopPropagation();
        var id = btn.getAttribute('data-pb4-publish') || '';
        if (!id) return;
        loadTree().then(function (tree) {
            var nodes = (tree && tree.paperTree && tree.paperTree.nodes) || [];
            var node = nodes.find(function (n) { return n && n.id === id && n.type === 'paper'; });
            if (!node) { toast('试卷不存在或已删除', 'error'); return; }
            openPublishDialog(node, {
                onDone: function () {
                    loadTree().then(function (t2) {
                        var nodes2 = (t2 && t2.paperTree && t2.paperTree.nodes) || [];
                        var n2 = nodes2.find(function (n) { return n && n.id === id; });
                        refreshPublishButtons(n2 || { id: id, publish: null });
                    }).catch(function () { refreshPublishButtons({ id: id, publish: null }); });
                }
            });
        }).catch(function () { toast('读取试卷失败', 'error'); });
    }, true);

    /* ------------------------------------------------------------------ 发布管理总览（admin/teacher） */

    UI.registerView({
        hash: '#/papers-publish',
        title: '发布管理',
        subtitle: '试卷发布总览（发布主入口在试卷详情页操作行；教师仅显示「我的试卷」与本人发布的卷）',
        launcherLabel: '发布管理',
        roles: ['admin', 'teacher'],
        mount: function (container) {
            var nodes = [];
            var filter = 'all';
            var listBox = el('div', { class: 'v4-pg-stack' });
            var filterSel = el('select', {
                class: 'v4-select',
                onchange: function () { filter = filterSel.value; render(); }
            }, [
                el('option', { value: 'all' }, '全部试卷'),
                el('option', { value: 'published' }, '已发布'),
                el('option', { value: 'draft' }, '未发布')
            ]);
            container.appendChild(el('section', { class: 'v4-card' }, [
                el('div', { class: 'v4-card-head' }, [
                    el('h3', { class: 'v4-section-title' }, '筛选'),
                    el('span', { class: 'v4-hint' }, '发布用于把试卷发给学生（学生端首页「我的试卷」在线查看；下载仅 PDF 且不含答案）')
                ]),
                el('div', { class: 'v4-filter-grid v4-filter-grid--3' }, [
                    el('label', { class: 'v4-field' }, [el('span', { class: 'v4-field-label' }, '发布状态'), filterSel])
                ]),
                listBox
            ]));

            function statusText(node) {
                var p = node.publish;
                if (!p || p.status !== 'published') return '未发布';
                var aud = p.audience === 'my_students' ? '全部我的学生' : ('指定学生 ' + ((p.studentIds || []).length) + ' 人');
                return '已发布 · ' + aud + ' · ' + (OVERRIDE_LABEL[p.answerOverride] || '跟随统一开关');
            }

            function unpublish(node) {
                UI.confirm('撤回后学生立即看不到这份试卷（已下载的 PDF 不受影响）。确认撤回？', { title: '撤回发布', okLabel: '撤回', danger: true }).then(function (yes) {
                    if (!yes) return;
                    api('/papers/' + encodeURIComponent(node.id) + '/unpublish', { method: 'POST', body: {} }).then(function (res) {
                        if (res.status === 200 && res.json && res.json.ok === true) { toast('已撤回', 'success'); reload(); }
                        else toast(UI.errorMessage(res, '撤回失败'), 'error');
                    });
                });
            }

            function render() {
                listBox.replaceChildren();
                var papers = nodes.filter(function (n) { return n.type === 'paper'; });
                if (filter === 'published') papers = papers.filter(function (n) { return n.publish && n.publish.status === 'published'; });
                if (filter === 'draft') papers = papers.filter(function (n) { return !(n.publish && n.publish.status === 'published'); });
                if (papers.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '没有符合条件的试卷（先在「精品卷」页面建卷）'));
                    return;
                }
                papers.forEach(function (node) {
                    var published = Boolean(node.publish && node.publish.status === 'published');
                    var actions = [];
                    if (!published) {
                        actions.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishDialog(node, { onDone: reload }); } }, '发布…'));
                    } else {
                        actions.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { openPublishDialog(node, { onDone: reload }); } }, '发布设置…'));
                        actions.push(el('button', { type: 'button', class: 'btn btn--ghost btn--sm v4-btn--danger', onclick: function () { unpublish(node); } }, '撤回'));
                    }
                    // M9：卡片复用 v3 精品卷 .pg-card 外壳（标题/标签/题数/文件夹/更新时间/来源）
                    var card = UI.pgCard(node, actions, [{ text: published ? '已发布' : '未发布' }], function () { openPublishDialog(node, { onDone: reload }); });
                    var extra = statusText(node) + (published && node.publish.publishedAt ? (' · 发布时间 ' + fmtTime(node.publish.publishedAt)) : '');
                    card.appendChild(el('div', { class: 'v4-hint v4-pg-status', text: extra }));
                    listBox.appendChild(card);
                });
            }

            function reload() {
                var ensure = (window.__pbV3Papers && typeof window.__pbV3Papers.ensureNodes === 'function')
                    ? window.__pbV3Papers.ensureNodes().catch(function () { return []; })
                    : Promise.resolve([]);
                Promise.all([loadTree(), ensure]).then(function (arr) {
                    var tree = arr[0];
                    if (tree && tree.ok === true && tree.paperTree && Array.isArray(tree.paperTree.nodes)) {
                        nodes = tree.paperTree.nodes;
                        // M8：教师只列「我的试卷」里的卷 + 本人发布的卷（管理员看全部）
                        if (roleOf() === 'teacher') {
                            var myId = me().id;
                            nodes = nodes.filter(function (n) {
                                if (!n || n.type !== 'paper') return true;
                                return n._pb4Writable === true || (n.publish && n.publish.publishedBy === myId);
                            });
                        }
                        render();
                    } else {
                        listBox.replaceChildren(el('p', { class: 'v4-empty', text: '读取卷树失败' }));
                    }
                }).catch(function () {
                    listBox.replaceChildren(el('p', { class: 'v4-empty', text: '读取卷树失败（网络异常）' }));
                });
            }

            reload();
        }
    });

    /* ------------------------------------------------------------------ 学生：首页内嵌「我的试卷」 */

    function pollExport(id) {
        return new Promise(function (resolve, reject) {
            var tries = 0;
            function tick() {
                api('/exports/' + encodeURIComponent(id)).then(function (res) {
                    if (res.status === 410) { reject(new Error('导出产物已过期，请重新生成')); return; }
                    if (res.status !== 200 || !res.json || res.json.ok !== true) { reject(new Error(UI.errorMessage(res, '查询导出状态失败'))); return; }
                    var job = res.json.data;
                    if (job.status === 'done') { resolve(job); return; }
                    if (job.status === 'failed') { reject(new Error((job.error && job.error.message) || '导出失败')); return; }
                    tries += 1;
                    if (tries > 240) { reject(new Error('导出超时，请稍后重试')); return; }
                    setTimeout(tick, 1500);
                }).catch(function () { reject(new Error('网络异常，查询导出状态失败')); });
            }
            tick();
        });
    }

    function renderStudentPapers() {
        if (!UI.state.user || UI.state.user.role !== 'student') return;
        var host = document.querySelector('.home-single');
        if (!host) return;
        var section = document.getElementById('v4-student-papers');
        if (!section) {
            section = el('section', { class: 'v4-student-papers', id: 'v4-student-papers' });
            var top = host.querySelector('.home-top');
            if (top && top.parentNode === host) host.insertBefore(section, top.nextSibling);
            else host.appendChild(section);
            section.appendChild(el('div', { class: 'v4-student-papers-head' }, [
                el('h2', { class: 'v4-student-papers-title', text: '我的试卷' }),
                el('span', { class: 'v4-hint', id: 'v4-student-papers-count', text: '' }),
                el('span', { class: 'v4-student-papers-spacer' }),
                el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { loadStudentPapers(); } }, '刷新')
            ]));
            section.appendChild(el('div', { class: 'v4-student-papers-list v4-pg-stack' }));
            section.appendChild(el('div', { class: 'v4-pager-wrap', id: 'v4-student-papers-pager' }));
        }
        var listBox = section.querySelector('.v4-student-papers-list');
        var pagerBox = section.querySelector('#v4-student-papers-pager');
        var countEl = section.querySelector('#v4-student-papers-count');
        var stateP = { page: 1, pageSize: 10, items: [] };
        if (section._stateP) stateP = section._stateP;
        section._stateP = stateP;

        function viewPaper(item) {
            api('/my-papers/' + encodeURIComponent(item.paperId)).then(function (res) {
                if (res.status !== 200 || !res.json || res.json.ok !== true) {
                    toast(UI.errorMessage(res, '无法打开试卷'), 'error');
                    loadStudentPapers();
                    return;
                }
                var visible = res.json.data.answerVisible === true;
                document.documentElement.dataset.pb4Answer = visible ? 'on' : 'off';
                window.location.hash = '#/papers/' + encodeURIComponent(item.paperId);
            });
        }

        function download(item, btn, statusNode) {
            if (btn.dataset.busy === '1') return;
            btn.dataset.busy = '1';
            btn.disabled = true;
            var oldLabel = btn.textContent;
            btn.textContent = '生成中…';
            statusNode.textContent = '正在生成 PDF（不含答案）…';
            function finish() {
                btn.dataset.busy = '';
                btn.disabled = false;
                btn.textContent = oldLabel;
                statusNode.textContent = '';
            }
            api('/my-papers/' + encodeURIComponent(item.paperId) + '/export', { method: 'POST', body: { format: 'pdf' } }).then(function (res) {
                if (res.status !== 202 || !res.json || res.json.ok !== true) throw new Error(UI.errorMessage(res, '发起导出失败'));
                return pollExport(res.json.data.exportId);
            }).then(function (job) {
                statusNode.textContent = '下载中…';
                return fetch('/physics-bank-v4/exports/' + encodeURIComponent(job.id) + '/download', { credentials: 'same-origin' }).then(function (r) {
                    if (!r.ok) throw new Error('下载失败（' + r.status + '）');
                    return r.blob().then(function (blob) { return { blob: blob, job: job }; });
                });
            }).then(function (result) {
                var url = URL.createObjectURL(result.blob);
                var a = document.createElement('a');
                a.href = url;
                a.download = result.job.primaryFile || ((item.name || '试卷') + '.pdf');
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
                toast('已下载 PDF（不含答案）', 'success');
            }).catch(function (err) {
                toast((err && err.message) ? err.message : '导出失败', 'error');
            }).then(finish, finish);
        }

        function renderPage() {
            var items = stateP.items;
            countEl.textContent = '共 ' + items.length + ' 套';
            listBox.replaceChildren();
            if (items.length === 0) {
                listBox.appendChild(el('p', { class: 'v4-empty' }, '还没有老师发布给你的试卷'));
                pagerBox.replaceChildren();
                return;
            }
            var nodesById = {};
            (stateP.nodes || []).forEach(function (n) { if (n && n.id) nodesById[n.id] = n; });
            var pages = Math.max(1, Math.ceil(items.length / stateP.pageSize));
            if (stateP.page > pages) stateP.page = pages;
            var slice = items.slice((stateP.page - 1) * stateP.pageSize, stateP.page * stateP.pageSize);
            slice.forEach(function (item) {
                var statusNode = el('div', { class: 'v4-hint v4-pg-status' });
                var dlBtn = el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { download(item, dlBtn, statusNode); } }, '下载 PDF（不含答案）');
                var viewBtn = el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: function () { viewPaper(item); } }, '查看');
                // M9：复用 v3 精品卷 .pg-card 外壳（与管理员/教师看到的试卷列表同一套外观）
                var node = nodesById[item.paperId] || {
                    id: item.paperId, name: item.name || '(未命名)',
                    ids: new Array(Number(item.questionCount) || 0).fill(''), parent: null, updatedAt: ''
                };
                var chips = [];
                if (item.publisherName) chips.push({ text: '发布人：' + item.publisherName });
                var card = UI.pgCard(node, [viewBtn, dlBtn], chips, function () { viewPaper(item); });
                card.appendChild(statusNode);
                listBox.appendChild(card);
            });
            pagerBox.replaceChildren(items.length > stateP.pageSize ? UI.pager({
                page: stateP.page, pageSize: stateP.pageSize, total: items.length, pages: pages,
                sizes: [10, 20, 50],
                onPage: function (p) { stateP.page = p; renderPage(); },
                onSize: function (sz) { stateP.pageSize = sz; stateP.page = 1; renderPage(); }
            }) : '');
        }

        function loadStudentPapers() {
            listBox.replaceChildren(el('p', { class: 'v4-hint' }, '加载中…'));
            pagerBox.replaceChildren();
            var ensure = (window.__pbV3Papers && typeof window.__pbV3Papers.ensureNodes === 'function')
                ? window.__pbV3Papers.ensureNodes().catch(function () { return []; })
                : Promise.resolve([]);
            Promise.all([api('/my-papers'), ensure]).then(function (arr) {
                var res = arr[0];
                if (res.status !== 200 || !res.json || res.json.ok !== true) {
                    listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, UI.errorMessage(res, '加载失败')));
                    return;
                }
                stateP.items = (res.json.data && res.json.data.items) || [];
                stateP.nodes = Array.isArray(arr[1]) ? arr[1] : [];
                renderPage();
            }).catch(function (error) {
                listBox.replaceChildren(el('p', { class: 'v4-text v4-text--error' }, '加载失败：' + error.message));
            });
        }

        loadStudentPapers();
    }

    /* ------------------------------------------------------------------ M9：学生试卷详情的答案显隐上下文 */

    /**
     * 学生进入 #/papers/<id>（无论从「我的试卷」点进、直接深链还是刷新）时：
     *   1) 先置 data-pb4-answer="off"（默认隐藏「显示答案/解析」，防闪现）；
     *   2) 调 /my-papers/:id 取生效值（统一开关 + 按卷覆盖）→ 设 on/off；404 → 回首页。
     * 离开 #/papers/ 一律清掉属性。取代旧版只在 viewPaper 点进时写入的一次性逻辑。
     */
    function studentRole() {
        return document.documentElement.dataset.pb4Role || roleOf();
    }

    function syncStudentAnswerContext() {
        var root = document.documentElement;
        if (studentRole() !== 'student') {
            if (root.dataset.pb4Answer) delete root.dataset.pb4Answer;
            return;
        }
        var hash = window.location.hash || '';
        var match = /^#\/papers\/([^/?#]+)/.exec(hash);
        if (!match) {
            if (root.dataset.pb4Answer) delete root.dataset.pb4Answer;
            return;
        }
        var paperId = match[1];
        try { paperId = decodeURIComponent(paperId); } catch (e) { /* 保持原样 */ }
        root.dataset.pb4Answer = 'off';
        api('/my-papers/' + encodeURIComponent(paperId)).then(function (res) {
            if ((window.location.hash || '') !== hash) return; // 已切换离开，忽略过期响应
            if (res.status === 200 && res.json && res.json.ok === true) {
                root.dataset.pb4Answer = res.json.data && res.json.data.answerVisible === true ? 'on' : 'off';
                return;
            }
            if (res.status === 404) {
                delete root.dataset.pb4Answer;
                toast('这份试卷不可查看', 'error');
                window.location.hash = '#/home';
            }
        }).catch(function () { /* 网络异常：保持 off（保守隐藏） */ });
    }

    window.addEventListener('hashchange', syncStudentAnswerContext);
    window.addEventListener('pb4:authed', function () { setTimeout(syncStudentAnswerContext, 0); });
    if (window.PB4Auth && window.PB4Auth.ready) {
        window.PB4Auth.ready.then(function (user) {
            if (!user) return;
            if (user.role === 'student') { setTimeout(renderStudentPapers, 0); setTimeout(syncStudentAnswerContext, 0); return; }
            if (user.role === 'admin' || user.role === 'teacher') ensurePaperFavs();
        });
    }
    setTimeout(syncStudentAnswerContext, 0);
})();
