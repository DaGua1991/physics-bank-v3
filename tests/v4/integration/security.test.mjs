import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers, ADMIN_INITIAL_PASSWORD } from '../helpers/server-harness.mjs';

test('T9：Cookie 属性（HttpOnly / SameSite=Lax / Path=/ / 内网不设 Secure）', async () => {
    const server = await startTestServer();
    try {
        const res = await server.request('POST', '/physics-bank-v4/auth/login', {
            body: { username: 'admin', password: ADMIN_INITIAL_PASSWORD }
        });
        assert.equal(res.status, 200, res.text.slice(0, 200));
        const cookie = res.setCookie || '';
        assert.match(cookie, /^pb4_sid=/);
        assert.match(cookie, /HttpOnly/i);
        assert.match(cookie, /SameSite=Lax/i);
        assert.match(cookie, /Path=\//);
        assert.equal(/;\s*Secure/i.test(cookie), false, '内网 HTTP 不设 Secure');
    } finally {
        await server.close();
    }
});

test('T9：口令不落审计/账号库明文/服务日志；错误文案防账号枚举', async () => {
    const server = await startTestServer();
    try {
        await seedUsers(server);
        const secrets = [ADMIN_INITIAL_PASSWORD, 'Teacher12345', 'TeacherNew12345', 'Student12345', 'StudentNew12345'];

        const auditDir = path.join(server.stateDir, 'audit');
        let auditText = '';
        for (const name of fs.readdirSync(auditDir)) auditText += fs.readFileSync(path.join(auditDir, name), 'utf8');
        assert.ok(auditText.length > 0, '应有审计记录');
        for (const secret of secrets) assert.equal(auditText.includes(secret), false, '审计不得含口令：' + secret);

        const usersText = fs.readFileSync(path.join(server.stateDir, 'accounts', 'users.json'), 'utf8');
        for (const secret of secrets) assert.equal(usersText.includes(secret), false, 'users.json 不得含口令明文：' + secret);
        assert.ok(usersText.includes('scrypt$'), '口令应为 scrypt 哈希存储');

        const logs = String(server.logs());
        for (const secret of secrets) assert.equal(logs.includes(secret), false, '服务日志不得含口令：' + secret);

        // 账号枚举：未知用户 vs 密码错误 → 同一 401 文案与 code
        const unknown = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'no_such_user', password: 'Whatever12345' } });
        const wrong = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'teacher_01', password: 'WrongPass12345' } });
        assert.equal(unknown.status, 401);
        assert.equal(wrong.status, 401);
        assert.equal(unknown.json.error.code, wrong.json.error.code);
        assert.equal(unknown.json.error.message, wrong.json.error.message, '未知用户与错密码返回同一文案（不泄露账号是否存在）');
    } finally {
        await server.close();
    }
});

test('T9：静态资源路径穿越被拒（404）；禁用账号后旧会话立即失效', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, teacherId } = await seedUsers(server);

        for (const url of [
            '/physics-bank-v4/assets/%2e%2e/%2e%2e/runtime/server.cjs',
            '/physics-bank-v4/assets/..%2f..%2fruntime%2fserver.cjs',
            '/physics-bank-v4/assets/%2e%2e%2fconfig%2fload.mjs',
            '/physics-bank-v4/assets/%2e%2e%5c%2e%2e%5cserver.cjs'
        ]) {
            const res = await server.request('GET', url);
            // URL 规范化可能先把 ../ 折叠成其它路径 → 未登录 401；未折叠时 serveAsset 校验拒绝 → 404。
            // 两者都不得返回文件内容（绝不能是 200）。
            assert.ok(res.status === 404 || res.status === 401, `${url} 应 404/401，实际 ${res.status}`);
            assert.equal(res.text.includes('createServer'), false, '不得泄露源码内容：' + url);
            assert.equal(res.text.includes('export function'), false, '不得泄露源码内容：' + url);
        }
        // 已登录态再试：不会因为带会话就放行
        const authed = await server.request('GET', '/physics-bank-v4/assets/..%2f..%2fruntime%2fserver.cjs', { cookie: admin.cookie });
        assert.ok(authed.status === 404 || authed.status === 401, '带会话也不得放行穿越请求');
        assert.equal(authed.text.includes('createServer'), false);
        const css = await server.request('GET', '/physics-bank-v4/assets/v4.css');
        assert.equal(css.status, 200, '正常静态资源仍可访问');

        const me1 = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: teacher.cookie });
        assert.equal(me1.status, 200);

        const disabled = await server.request('POST', `/physics-bank-v4/users/${encodeURIComponent(teacherId)}/status`, {
            cookie: admin.cookie,
            csrf: admin.csrf,
            body: { status: 'disabled' }
        });
        assert.equal(disabled.status, 200, disabled.text.slice(0, 200));

        const me2 = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: teacher.cookie });
        assert.equal(me2.status, 401, '禁用后旧会话立即失效');
    } finally {
        await server.close();
    }
});
