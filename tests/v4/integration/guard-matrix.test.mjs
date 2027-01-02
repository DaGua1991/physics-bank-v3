import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { seedUsers, startTestServer } from '../helpers/server-harness.mjs';

test('守护表（v4 开）：三角色对 v1/v2/v4 路由的放行与拒绝', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student, teacherId } = await seedUsers(server);

        // —— 学生：只读放行（带投影），写/管理一律 403 ——
        const sItems = await server.request('GET', '/physics-bank/items?page=1&pageSize=50', { cookie: student.cookie });
        assert.equal(sItems.status, 200);
        assert.ok(sItems.json.items.length > 0);
        for (const item of sItems.json.items) {
            assert.equal('answer' in item, false, '学生列表不得含 answer');
            assert.equal('analysis' in item, false, '学生列表不得含 analysis');
            assert.equal('answerSource' in item, false, '学生列表不得含 answerSource');
        }
        const tItems = await server.request('GET', '/physics-bank/items?page=1&pageSize=50', { cookie: teacher.cookie });
        assert.equal(tItems.status, 200);
        assert.equal('answer' in tItems.json.items[0], true, '教师列表应保留 answer');

        const studentDenied = [
            ['POST', '/physics-bank/items/update', { ids: [], patch: {} }],
            ['POST', '/physics-bank/commit', {}],
            ['POST', '/physics-bank-v2/intake/commit', {}],
            ['GET', '/physics-bank-v2/settings', undefined],
            ['GET', '/physics-bank/trash', undefined],
            ['GET', '/physics-bank-v4/users', undefined],
            ['GET', '/physics-bank-v4/index/status', undefined],
            ['GET', '/physics-bank/unknown-route', undefined]
        ];
        for (const [method, url, body] of studentDenied) {
            const res = await server.request(method, url, { cookie: student.cookie, csrf: student.csrf, body });
            assert.equal(res.status, 403, `学生应被拒：${method} ${url} → ${res.status} ${res.text.slice(0, 120)}`);
            assert.equal(res.json.error.code, 'FORBIDDEN', `${method} ${url}`);
        }

        // M4：学生可读精品卷树（GET 放开，响应由投影过滤为可见已发布卷）；写卷树仍 403
        const sPapers = await server.request('GET', '/physics-bank-v2/papers', { cookie: student.cookie });
        assert.equal(sPapers.status, 200, sPapers.text.slice(0, 120));
        const sPapersWrite = await server.request('POST', '/physics-bank-v2/papers/nodes', { cookie: student.cookie, csrf: student.csrf, body: { type: 'paper', name: 'x' } });
        assert.equal(sPapersWrite.status, 403, '学生写卷树仍被拒');

        // —— 教师：只读题库 + 组卷/导出可用；导入/草稿/直接入库/改题/管理被拒（M8 收紧） ——
        for (const url of ['/physics-bank/commit', '/physics-bank/staging/item/confirm', '/physics-bank/tex/auto-import', '/physics-bank-v2/intake/commit']) {
            const res = await server.request('POST', url, { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
            assert.equal(res.status, 403, `教师不能直接入库：${url}`);
            assert.equal(res.json.error.code, 'FORBIDDEN');
            assert.ok(String(res.json.error.details?.hint ?? '').includes('/physics-bank-v4/submissions'), `教师提交应提示走投稿：${url}`);
        }
        for (const [method, url] of [['POST', '/physics-bank/items/update'], ['POST', '/physics-bank/items/delete'], ['GET', '/physics-bank/trash'], ['GET', '/physics-bank-v2/settings'], ['GET', '/physics-bank-v4/users'], ['GET', '/physics-bank/unknown-route']]) {
            const res = await server.request(method, url, { cookie: teacher.cookie, csrf: teacher.csrf, body: method === 'POST' ? {} : undefined });
            assert.equal(res.status, 403, `教师应被拒：${method} ${url}`);
        }
        const tConfig = await server.request('GET', '/physics-bank/config', { cookie: teacher.cookie });
        assert.equal(tConfig.status, 200, '教师可读配置');
        // M8：策略收紧——草稿/暂存/扫描/入库均仅 admin
        for (const draftUrl of ['/physics-bank/draft/save', '/physics-bank/tex-scan', '/physics-bank/staging/item', '/physics-bank-v2/intake/recognize']) {
            const tDraft = await server.request('POST', draftUrl, { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
            assert.equal(tDraft.status, 403, `M8 教师不可用编辑/导入接口：${draftUrl}`);
            assert.equal(tDraft.json.error.code, 'FORBIDDEN');
        }

        // CR-12：features 以认证用户为准，忽略可伪造的 x-physics-user
        const features = await server.request('GET', '/physics-bank-v2/features', { cookie: teacher.cookie, headers: { 'x-physics-user': 'admin' } });
        assert.equal(features.status, 200);
        assert.equal(features.json.user, teacher.user.id, 'features.user 应为认证用户 id，不受 x-physics-user 影响');

        // —— 管理员：purge 恒 403；运行期切根 403 DISABLED_IN_V4；索引/重建可用 ——
        const purge = await server.request('POST', '/physics-bank/trash/purge', { cookie: admin.cookie, csrf: admin.csrf, body: { trashIds: [] } });
        assert.equal(purge.status, 403);
        assert.equal(purge.json.error.code, 'PURGE_DISABLED');
        const settingsWrite = await server.request('POST', '/physics-bank-v2/settings', { cookie: admin.cookie, csrf: admin.csrf, body: { bankRoot: '/tmp/x' } });
        assert.equal(settingsWrite.status, 403);
        assert.equal(settingsWrite.json.error.code, 'DISABLED_IN_V4');
        const status = await server.request('GET', '/physics-bank-v4/index/status', { cookie: admin.cookie });
        assert.equal(status.status, 200);
        assert.equal(status.json.data.ready, true);
        const reindex = await server.request('POST', '/physics-bank-v4/admin/reindex', { cookie: admin.cookie, csrf: admin.csrf, body: { mode: 'reconcile' } });
        assert.equal(reindex.status, 200);
        assert.equal(reindex.json.ok, true);
        const missing = await server.request('GET', '/physics-bank/unknown-route', { cookie: admin.cookie });
        assert.equal(missing.status, 404, '管理员通过守卫后由路由返回 404');

        // 管理员代管教师开关（需 teacherId）
        const adminSet = await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: admin.cookie, csrf: admin.csrf, body: { studentAnswerAccess: true, teacherId } });
        assert.equal(adminSet.status, 200);
        assert.equal(adminSet.json.data.studentAnswerAccess, true);

        // 权限拒绝写入审计
        const auditDir = path.join(server.stateDir, 'audit');
        const auditText = fs.readdirSync(auditDir).filter((n) => n.endsWith('.jsonl')).map((n) => fs.readFileSync(path.join(auditDir, n), 'utf8')).join('');
        assert.ok(auditText.includes('"action":"permission.denied"'));
        assert.ok(auditText.includes('"action":"settings.write_blocked"'));
    } finally {
        await server.close();
    }
});

test('回归（不设 PB_V4）：v3 原行为不变，无需登录、无 v4 路由', async () => {
    const server = await startTestServer({ withV4: false });
    try {
        const health = await server.request('GET', '/healthz');
        assert.equal(health.status, 200);
        assert.equal(health.json.routes, 131, '不设 PB_V4 时应仍为 131 条路由');
        const items = await server.request('GET', '/physics-bank/items?page=1&pageSize=2');
        assert.equal(items.status, 200, '无守卫时题库列表匿名可读');
        assert.equal('answer' in items.json.items[0], true, '无守卫时不做投影（v3 原行为）');
        const v4 = await server.request('GET', '/physics-bank-v4/index/status');
        assert.equal(v4.status, 404);
    } finally {
        await server.close();
    }
});
