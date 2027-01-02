import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

function deniedCount(stateDir) {
    const dir = path.join(stateDir, 'audit');
    let count = 0;
    try {
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.jsonl')) continue;
            for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split('\n')) {
                if (!line) continue;
                try {
                    const record = JSON.parse(line);
                    if (record && record.action === 'permission.denied') count += 1;
                } catch {
                    /* 跳过坏行 */
                }
            }
        }
    } catch {
        /* 无审计目录 */
    }
    return count;
}

test('admin overview/audit：仅 admin 可访问，未登录 401、教师/学生 403', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);

        assert.equal((await server.request('GET', '/physics-bank-v4/admin/overview')).status, 401);
        assert.equal((await server.request('GET', '/physics-bank-v4/admin/audit')).status, 401);

        for (const who of [teacher, student]) {
            assert.equal((await server.request('GET', '/physics-bank-v4/admin/overview', { cookie: who.cookie })).status, 403);
            assert.equal((await server.request('GET', '/physics-bank-v4/admin/audit', { cookie: who.cookie })).status, 403);
        }

        const overview = await server.request('GET', '/physics-bank-v4/admin/overview', { cookie: admin.cookie });
        assert.equal(overview.status, 200, overview.text);
        const data = overview.json.data;
        assert.equal(typeof data.generatedAt, 'string');
        assert.ok(data.questions && typeof data.questions === 'object');
        assert.equal(data.users.total, 3);
        assert.deepEqual(data.users.byRole, { admin: 1, teacher: 1, student: 1 });
        assert.equal(data.users.active, 3);
        assert.equal(data.submissions.total, 0);
        assert.equal(data.corrections.total, 0);
        assert.equal(data.papers.papers, 0);
        assert.ok(data.index && typeof data.index === 'object');

        const audit = await server.request('GET', '/physics-bank-v4/admin/audit', { cookie: admin.cookie });
        assert.equal(audit.status, 200, audit.text);
        assert.ok(Array.isArray(audit.json.data.items));
        assert.ok(audit.json.data.total >= 1, 'seed 过程已有登录/建号审计');
        assert.equal(audit.json.data.page, 1);
        assert.equal(audit.json.data.pageSize, 50);
    } finally {
        await server.close();
    }
});

test('admin audit：actor/action 过滤、pageSize 夹紧、非法日期 400、12 个月截断', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacherId } = await seedUsers(server);

        const loginOnly = await server.request('GET', '/physics-bank-v4/admin/audit?action=login.success', { cookie: admin.cookie });
        assert.equal(loginOnly.status, 200);
        assert.ok(loginOnly.json.data.total >= 1);
        assert.ok(loginOnly.json.data.items.every((item) => item.action === 'login.success'));

        const none = await server.request('GET', '/physics-bank-v4/admin/audit?action=nope.nope', { cookie: admin.cookie });
        assert.equal(none.json.data.total, 0);
        assert.deepEqual(none.json.data.items, []);

        const prefixed = await server.request('GET', '/physics-bank-v4/admin/audit?action=user.*', { cookie: admin.cookie });
        assert.ok(prefixed.json.data.total >= 1);
        assert.ok(prefixed.json.data.items.every((item) => String(item.action).startsWith('user.')));

        const byActor = await server.request('GET', `/physics-bank-v4/admin/audit?actor=${encodeURIComponent(teacherId)}`, { cookie: admin.cookie });
        assert.ok(byActor.json.data.items.every((item) => item.actorId === teacherId));

        const byRole = await server.request('GET', '/physics-bank-v4/admin/audit?actor=admin', { cookie: admin.cookie });
        assert.ok(byRole.json.data.items.every((item) => item.actorRole === 'admin'));

        const clamped = await server.request('GET', '/physics-bank-v4/admin/audit?pageSize=999', { cookie: admin.cookie });
        assert.equal(clamped.status, 200);
        assert.equal(clamped.json.data.pageSize, 100, 'pageSize 上限夹紧 100');

        const paged = await server.request('GET', '/physics-bank-v4/admin/audit?pageSize=1&page=2', { cookie: admin.cookie });
        assert.equal(paged.status, 200);
        assert.equal(paged.json.data.page, 2);
        assert.ok(paged.json.data.items.length <= 1);

        const badFrom = await server.request('GET', '/physics-bank-v4/admin/audit?from=not-a-date', { cookie: admin.cookie });
        assert.equal(badFrom.status, 400);
        assert.equal(badFrom.json.error.code, 'VALIDATION_FAILED');

        const reversed = await server.request('GET', '/physics-bank-v4/admin/audit?from=2027-01-02&to=2027-01-01', { cookie: admin.cookie });
        assert.equal(reversed.status, 400);

        const wide = await server.request('GET', '/physics-bank-v4/admin/audit?from=2020-01-01', { cookie: admin.cookie });
        assert.equal(wide.status, 200);
        assert.equal(wide.json.data.window.truncated, true, '超过 12 个月截断并标记');
    } finally {
        await server.close();
    }
});

test('审计口径：被拒的 GET 不写 permission.denied，被拒的 POST 照写', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);
        const before = deniedCount(server.stateDir);

        // GET 403：学生读 /physics-bank/config（策略 v1.config.read 仅 AT）→ 不写审计
        const gotConfig = await server.request('GET', '/physics-bank/config', { cookie: student.cookie });
        assert.equal(gotConfig.status, 403);
        // GET 403：教师读 /physics-bank/trash（仅 admin）→ 不写审计
        const gotTrash = await server.request('GET', '/physics-bank/trash', { cookie: teacher.cookie });
        assert.equal(gotTrash.status, 403);
        assert.equal(deniedCount(server.stateDir), before, '被拒的 GET 不写 permission.denied');

        // POST 403：学生越权写题库 → 写 permission.denied
        const postUpdate = await server.request('POST', '/physics-bank/items/update', {
            cookie: student.cookie,
            csrf: student.csrf,
            body: { ids: [], patch: {} }
        });
        assert.equal(postUpdate.status, 403);
        assert.equal(deniedCount(server.stateDir), before + 1, '被拒的 POST 照写');

        const audit = await server.request('GET', '/physics-bank-v4/admin/audit?action=permission.denied', { cookie: admin.cookie });
        assert.equal(audit.status, 200);
        assert.ok(audit.json.data.total >= 1);
        assert.equal(audit.json.data.items[0].actorRole, 'student');
    } finally {
        await server.close();
    }
});
