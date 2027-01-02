/*
 * 试卷发布 / 我的试卷（M4 · CR-16）
 * 教师/管理员「试卷发布」：发布 / 改范围·答案策略 / 更新发布 / 撤回（写 papers.json 节点的 publish 字段）。
 *   题目显示与导出（PDF / 工程 ZIP）继续用 v3 精品卷原页面与组件，本文件不渲染题卡。
 * 学生「我的试卷」：列表 →「查看」跳原生 #/papers/<id>（题卡由 v3 组件渲染；答案开关由 v4.css 控制显隐）；
 *   「下载 PDF」走 v4 异步导出（仅 PDF、恒无答案）；无 ZIP、无答案下载。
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

    /* ------------------------------------------------------------------ 教师 / 管理员：试卷发布 */

    UI.registerView({
        hash: '#/papers-publish',
        title: '试卷发布',
        launcherLabel: '试卷发布',
        roles: ['admin', 'teacher'],
        mount: function (container) {
            var nodes = [];
            var filter = 'all';
            var listBox = el('div', { class: 'v4-list' });
            var filterSel = el('select', {
                class: 'v4-select',
                onchange: function () { filter = filterSel.value; render(); }
            }, [
                el('option', { value: 'all' }, '全部试卷'),
                el('option', { value: 'published' }, '已发布'),
                el('option', { value: 'draft' }, '未发布')
            ]);
            container.appendChild(el('div', { class: 'v4-toolbar' }, [
                el('div', { class: 'v4-toolbar-left' }, [filterSel]),
                el('div', { class: 'v4-toolbar-right' })
            ]));
            container.appendChild(el('p', { class: 'v4-hint' }, '发布用于把试卷发给学生（学生端「我的试卷」在线查看，下载仅 PDF 且不含答案）。导出 PDF / 工程 ZIP 仍在「精品卷」页面，题目显示复用同一套题卡。'));
            container.appendChild(listBox);

            function statusText(node) {
                var p = node.publish;
                if (!p || p.status !== 'published') return '未发布';
                var aud = p.audience === 'my_students' ? '全部我的学生' : ('指定学生 ' + ((p.studentIds || []).length) + ' 人');
                return '已发布 · ' + aud + ' · ' + (OVERRIDE_LABEL[p.answerOverride] || '跟随统一开关');
            }

            function render() {
                listBox.innerHTML = '';
                var papers = nodes.filter(function (n) { return n.type === 'paper'; });
                if (filter === 'published') papers = papers.filter(function (n) { return n.publish && n.publish.status === 'published'; });
                if (filter === 'draft') papers = papers.filter(function (n) { return !(n.publish && n.publish.status === 'published'); });
                if (papers.length === 0) {
                    listBox.appendChild(el('p', { class: 'v4-empty' }, '没有符合条件的试卷（先在「精品卷」页面建卷）'));
                    return;
                }
                papers.forEach(function (node) {
                    var published = Boolean(node.publish && node.publish.status === 'published');
                    var actions = el('span', { class: 'v4-row-actions' });
                    if (!published) {
                        actions.appendChild(el('button', { type: 'button', class: 'v4-btn v4-btn--primary v4-btn--sm', onclick: function () { openPublish(node, false); } }, '发布…'));
                    } else {
                        actions.appendChild(el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { openPublish(node, true); } }, '改范围/答案'));
                        actions.appendChild(el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { republish(node); } }, '更新发布'));
                        actions.appendChild(el('button', { type: 'button', class: 'v4-btn v4-btn--sm v4-btn--danger', onclick: function () { unpublish(node); } }, '撤回'));
                    }
                    var line = el('div', { class: 'v4-row-head' }, [
                        el('span', { class: 'v4-row-title', text: node.name || '(未命名)' }),
                        el('span', { class: 'v4-badge' + (published ? ' v4-badge--processed' : ''), text: published ? '已发布' : '未发布' }),
                        el('span', { class: 'v4-hint', text: ((node.ids || []).length) + ' 题 · ' + (folderPathOf(nodes, node) || '根目录') }),
                        actions
                    ]);
                    var extra = statusText(node) + (published && node.publish.publishedAt ? (' · 发布时间 ' + fmtTime(node.publish.publishedAt)) : '');
                    listBox.appendChild(el('div', { class: 'v4-row' }, [line, el('div', { class: 'v4-hint', text: extra })]));
                });
            }

            function reload() {
                loadTree().then(function (tree) {
                    if (tree && tree.ok === true && tree.paperTree && Array.isArray(tree.paperTree.nodes)) {
                        nodes = tree.paperTree.nodes;
                        render();
                    } else {
                        listBox.innerHTML = '';
                        listBox.appendChild(el('p', { class: 'v4-empty', text: '读取卷树失败' }));
                    }
                }).catch(function () {
                    listBox.innerHTML = '';
                    listBox.appendChild(el('p', { class: 'v4-empty', text: '读取卷树失败（网络异常）' }));
                });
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

            function openPublish(node, isPatch) {
                var role = (UI.state.user && UI.state.user.role) || '';
                var cur = node.publish || {};
                var audience = isPatch ? (cur.audience === 'student_ids' ? 'student_ids' : (role === 'teacher' ? 'my_students' : 'student_ids')) : (role === 'teacher' ? 'my_students' : 'student_ids');
                var override = isPatch ? (cur.answerOverride || 'inherit') : 'inherit';
                var selected = {};
                (isPatch && Array.isArray(cur.studentIds) ? cur.studentIds : []).forEach(function (id) { selected[id] = true; });
                var candidates = [];

                var studentsBox = el('div', { class: 'v4-check-list' }, el('span', { class: 'v4-hint' }, '加载学生名单…'));
                var radioName = 'v4-pub-aud-' + Math.random().toString(36).slice(2, 8);
                var radios = [];
                function radio(value, label) {
                    var input = el('input', { type: 'radio', name: radioName, value: value });
                    input.checked = audience === value;
                    input.addEventListener('change', function () { if (input.checked) { audience = value; refreshStudentsBox(); } });
                    radios.push(input);
                    return el('label', { class: 'v4-radio' }, [input, el('span', { text: label })]);
                }
                var overrideSel = el('select', { class: 'v4-select', onchange: function () { override = overrideSel.value; } }, Object.keys(OVERRIDE_LABEL).map(function (key) {
                    var opt = el('option', { value: key }, OVERRIDE_LABEL[key]);
                    if (key === override) opt.selected = true;
                    return opt;
                }));

                function refreshStudentsBox() {
                    studentsBox.innerHTML = '';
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

                UI.modal({
                    title: (isPatch ? '修改发布设置：' : '发布试卷：') + (node.name || '(未命名)'),
                    wide: true,
                    content: fields,
                    actions: [
                        { label: '取消', onClick: function (close) { close(); } },
                        {
                            label: isPatch ? '保存设置' : '发布', primary: true,
                            onClick: function (close) {
                                var payload = { audience: audience, answerOverride: override };
                                if (audience === 'student_ids') {
                                    payload.studentIds = Object.keys(selected).filter(function (id) { return selected[id] === true; });
                                    if (payload.studentIds.length === 0) { toast('请至少选择一名学生', 'error'); return; }
                                }
                                var url = '/papers/' + encodeURIComponent(node.id) + '/publish';
                                api(url, { method: isPatch ? 'PATCH' : 'POST', body: payload }).then(function (res) {
                                    if (res.status === 200 && res.json && res.json.ok === true) {
                                        close();
                                        toast(isPatch ? '已更新发布设置' : '已发布', 'success');
                                        reload();
                                    } else {
                                        toast(UI.errorMessage(res, '操作失败'), 'error');
                                    }
                                });
                            }
                        }
                    ]
                });
                refreshStudentsBox();
            }

            function republish(node) {
                var cur = node.publish || {};
                UI.confirm('用当前卷内容刷新发布快照？（学生端看到的题号顺序/导出配置会更新为现在的卷；发布对象与答案策略不变）', { title: '更新发布', okLabel: '更新发布' }).then(function (yes) {
                    if (!yes) return;
                    var payload = { audience: cur.audience || 'my_students', answerOverride: cur.answerOverride || 'inherit' };
                    if (payload.audience === 'student_ids') payload.studentIds = cur.studentIds || [];
                    api('/papers/' + encodeURIComponent(node.id) + '/publish', { method: 'POST', body: payload }).then(function (res) {
                        if (res.status === 200 && res.json && res.json.ok === true) { toast('已更新发布', 'success'); reload(); }
                        else toast(UI.errorMessage(res, '更新发布失败'), 'error');
                    });
                });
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

            reload();
        }
    });

    /* ------------------------------------------------------------------ 学生：我的试卷 */

    UI.registerView({
        hash: '#/my-papers',
        title: '我的试卷',
        launcherLabel: '我的试卷',
        roles: ['student'],
        mount: function (container) {
            var listBox = el('div', { class: 'v4-list' });
            container.appendChild(el('p', { class: 'v4-hint' }, '这里是你老师发布的试卷。点「查看」进入试卷详情（题目使用题库现有题卡显示）；下载的 PDF 不含答案，答案只能在详情页在线查看（是否可见由老师与本卷设置决定）。'));
            container.appendChild(listBox);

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

            function viewPaper(item) {
                api('/my-papers/' + encodeURIComponent(item.paperId)).then(function (res) {
                    if (res.status !== 200 || !res.json || res.json.ok !== true) {
                        toast(UI.errorMessage(res, '无法打开试卷'), 'error');
                        reload();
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

            function reload() {
                api('/my-papers').then(function (res) {
                    listBox.innerHTML = '';
                    if (res.status !== 200 || !res.json || res.json.ok !== true) {
                        listBox.appendChild(el('p', { class: 'v4-empty', text: UI.errorMessage(res, '加载失败') }));
                        return;
                    }
                    var items = (res.json.data && res.json.data.items) || [];
                    if (items.length === 0) {
                        listBox.appendChild(el('p', { class: 'v4-empty' }, '暂时没有老师发布给你的试卷'));
                        return;
                    }
                    items.forEach(function (item) {
                        var statusNode = el('div', { class: 'v4-hint' });
                        var dlBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--sm', onclick: function () { download(item, dlBtn, statusNode); } }, '下载 PDF（不含答案）');
                        var viewBtn = el('button', { type: 'button', class: 'v4-btn v4-btn--primary v4-btn--sm', onclick: function () { viewPaper(item); } }, '查看');
                        listBox.appendChild(el('div', { class: 'v4-card' }, [
                            el('div', { class: 'v4-row-head' }, [
                                el('span', { class: 'v4-row-title', text: item.name || '(未命名)' }),
                                el('span', { class: 'v4-hint', text: (item.questionCount || 0) + ' 题' }),
                                el('span', { class: 'v4-row-actions' }, [viewBtn, dlBtn])
                            ]),
                            el('div', { class: 'v4-hint', text: '发布人：' + (item.publisherName || '—') + ' · 发布时间：' + fmtTime(item.publishedAt) + (item.folderPath ? (' · ' + item.folderPath) : '') }),
                            statusNode
                        ]));
                    });
                });
            }

            reload();
        }
    });

    // 离开 #/papers/<id> 后清掉“按卷答案”标记（避免影响下次进入时的开关显隐）
    window.addEventListener('hashchange', function () {
        if ((window.location.hash || '').indexOf('#/papers/') !== 0 && document.documentElement.dataset.pb4Answer) {
            delete document.documentElement.dataset.pb4Answer;
        }
    });
})();
