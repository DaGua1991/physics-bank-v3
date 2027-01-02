import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADMIN_INITIAL_PASSWORD, adminSession, seedUsers, startTestServer } from '../helpers/server-harness.mjs';

test('首启：初始口令文件 0600 且不落日志；登录→强制改密→旧会话失效→新会话生效', async () => {
    const server = await startTestServer();
    try {
        const pwFile = path.join(server.stateDir, 'accounts', 'initial-admin-password.txt');
        assert.equal(fs.existsSync(pwFile), true, '应生成初始口令文件');
        assert.equal(fs.statSync(pwFile).mode & 0o777, 0o600);
        assert.equal(fs.readFileSync(pwFile, 'utf8').trim(), ADMIN_INITIAL_PASSWORD);
        const usersFile = path.join(server.stateDir, 'accounts', 'users.json');
        assert.equal(fs.statSync(usersFile).mode & 0o777, 0o600);

        // 日志只提路径，不含口令本身
        const logs = server.logs();
        assert.equal(logs.includes(ADMIN_INITIAL_PASSWORD), false, '日志不得含初始口令');
        assert.ok(logs.includes('initial-admin-password.txt'));

        // 错误口令：统一 401 文案
        const bad = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'admin', password: 'wrong-password-1' } });
        assert.equal(bad.status, 401);
        assert.equal(bad.json.error.code, 'UNAUTHENTICATED');
        const ghost = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'nobody_here', password: 'whatever12345' } });
        assert.equal(ghost.status, 401);
        assert.equal(ghost.json.error.message, bad.json.error.message, '不存在的用户与错密码文案一致（防枚举）');

        // 缺字段 400
        const missing = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'admin' } });
        assert.equal(missing.status, 400);
        assert.equal(missing.json.error.code, 'VALIDATION_FAILED');

        // 正常登录
        const first = await server.login('admin', ADMIN_INITIAL_PASSWORD);
        assert.equal(first.mustChangePassword, true);
        assert.ok(first.cookie, '应下发会话 Cookie');
        assert.match(first.response.setCookie, /HttpOnly/);
        assert.match(first.response.setCookie, /SameSite=Lax/);
        assert.match(first.response.setCookie, /Path=\//);
        assert.equal(first.response.setCookie.includes('Secure'), false, 'HTTP 内网不设 Secure');

        // 改密前：数据接口被强制改密拦住；/auth/me 放行
        const blocked = await server.request('GET', '/physics-bank/items', { cookie: first.cookie });
        assert.equal(blocked.status, 403);
        assert.equal(blocked.json.error.code, 'MUST_CHANGE_PASSWORD');
        const meBefore = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: first.cookie });
        assert.equal(meBefore.status, 200);
        assert.equal(meBefore.json.data.mustChangePassword, true);
        assert.ok(meBefore.json.data.capabilities.includes('user.manage'));

        // 改密校验
        const wrongOld = await server.request('POST', '/physics-bank-v4/auth/change-password', { cookie: first.cookie, csrf: first.csrf, body: { oldPassword: 'not-the-old-one-1', newPassword: 'AdminNew12345' } });
        assert.equal(wrongOld.status, 400);
        const sameAsOld = await server.request('POST', '/physics-bank-v4/auth/change-password', { cookie: first.cookie, csrf: first.csrf, body: { oldPassword: ADMIN_INITIAL_PASSWORD, newPassword: ADMIN_INITIAL_PASSWORD } });
        assert.equal(sameAsOld.status, 400);
        const weak = await server.request('POST', '/physics-bank-v4/auth/change-password', { cookie: first.cookie, csrf: first.csrf, body: { oldPassword: ADMIN_INITIAL_PASSWORD, newPassword: 'short1' } });
        assert.equal(weak.status, 400);

        // 改密成功：发新 Cookie；旧会话失效；初始口令文件被删
        const changed = await server.request('POST', '/physics-bank-v4/auth/change-password', { cookie: first.cookie, csrf: first.csrf, body: { oldPassword: ADMIN_INITIAL_PASSWORD, newPassword: 'AdminNew12345' } });
        assert.equal(changed.status, 200);
        assert.ok(changed.json.data.csrfToken);
        assert.ok(changed.sidCookie);
        assert.equal(fs.existsSync(pwFile), false, '首次改密成功后应删除初始口令文件');

        const oldCookieMe = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: first.cookie });
        assert.equal(oldCookieMe.status, 401, '改密后旧会话立即失效');

        const newMe = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: changed.sidCookie });
        assert.equal(newMe.status, 200);
        assert.equal(newMe.json.data.mustChangePassword, false);
        assert.equal(newMe.json.data.user.username, 'admin');
        assert.equal(newMe.json.data.csrfToken, changed.json.data.csrfToken);

        // 数据接口恢复可用
        const items = await server.request('GET', '/physics-bank/items?page=1&pageSize=2', { cookie: changed.sidCookie });
        assert.equal(items.status, 200);

        // 再次登录用新密码；旧密码失败
        const relogin = await server.login('admin', 'AdminNew12345');
        assert.equal(relogin.mustChangePassword, false);
        const oldPw = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'admin', password: ADMIN_INITIAL_PASSWORD } });
        assert.equal(oldPw.status, 401);

        // 日志仍不含任何口令
        const logsAfter = server.logs();
        assert.equal(logsAfter.includes(ADMIN_INITIAL_PASSWORD), false);
        assert.equal(logsAfter.includes('AdminNew12345'), false);
    } finally {
        await server.close();
    }
});

test('建号/改角色/禁用/重置的守护规则与即时生效；教师开关与审计', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student, teacherId } = await seedUsers(server);

        // 重复用户名 409；弱口令 400；学生缺老师 400；老师非教师 400
        const dup = await server.request('POST', '/physics-bank-v4/users', { cookie: admin.cookie, csrf: admin.csrf, body: { username: 'TEACHER_01', displayName: '重名', role: 'teacher', initialPassword: 'Teacher12345' } });
        assert.equal(dup.status, 409);
        assert.equal(dup.json.error.code, 'ALREADY_EXISTS');
        const weak = await server.request('POST', '/physics-bank-v4/users', { cookie: admin.cookie, csrf: admin.csrf, body: { username: 'weak_01', displayName: '弱', role: 'teacher', initialPassword: '123' } });
        assert.equal(weak.status, 400);
        const noTeacher = await server.request('POST', '/physics-bank-v4/users', { cookie: admin.cookie, csrf: admin.csrf, body: { username: 'stu_x', displayName: '无老师', role: 'student', initialPassword: 'Student12345' } });
        assert.equal(noTeacher.status, 400);
        const badTeacher = await server.request('POST', '/physics-bank-v4/users', { cookie: admin.cookie, csrf: admin.csrf, body: { username: 'stu_y', displayName: '错老师', role: 'student', teacherId: admin.user.id, initialPassword: 'Student12345' } });
        assert.equal(badTeacher.status, 400);

        // 列表：不含 passwordHash，含 teacherName/studentCount
        const list = await server.request('GET', '/physics-bank-v4/users?page=1&pageSize=50', { cookie: admin.cookie });
        assert.equal(list.status, 200);
        assert.equal(list.text.includes('scrypt'), false);
        const teacherRow = list.json.data.items.find((user) => user.username === 'teacher_01');
        assert.equal(teacherRow.studentCount, 1);
        const studentRow = list.json.data.items.find((user) => user.username === 'student_01');
        assert.equal(studentRow.teacherName, '张老师');

        // 教师会话可用；查看自己的 profile
        const profile = await server.request('GET', '/physics-bank-v4/teacher/profile', { cookie: teacher.cookie });
        assert.equal(profile.status, 200);
        assert.equal(profile.json.data.studentAnswerAccess, false);
        assert.equal(profile.json.data.students.length, 1);
        assert.equal(profile.json.data.students[0].username, 'student_01');

        // 教师开关：开 → 学生可见；写审计
        const turnedOn = await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true } });
        assert.equal(turnedOn.status, 200);
        assert.equal(turnedOn.json.data.studentAnswerAccess, true);

        // admin 代管（需 teacherId）；教师不能查别的老师
        const adminProfile = await server.request('GET', `/physics-bank-v4/teacher/profile?teacherId=${teacherId}`, { cookie: admin.cookie });
        assert.equal(adminProfile.status, 200);
        assert.equal(adminProfile.json.data.studentAnswerAccess, true);
        const t2 = await server.request('POST', '/physics-bank-v4/users', { cookie: admin.cookie, csrf: admin.csrf, body: { username: 'teacher_02', displayName: '王老师', role: 'teacher', initialPassword: 'Teacher12345' } });
        const otherTeacherProfile = await server.request('GET', `/physics-bank-v4/teacher/profile?teacherId=${t2.json.data.id}`, { cookie: teacher.cookie });
        assert.equal(otherTeacherProfile.status, 403);

        // 最后管理员保护
        const demote = await server.request('PATCH', `/physics-bank-v4/users/${admin.user.id}`, { cookie: admin.cookie, csrf: admin.csrf, body: { role: 'teacher' } });
        assert.equal(demote.status, 409);
        assert.equal(demote.json.error.code, 'LAST_ADMIN');
        const disableAdmin = await server.request('POST', `/physics-bank-v4/users/${admin.user.id}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'disabled' } });
        assert.equal(disableAdmin.status, 409);

        // 禁用学生：其会话立即失效（401），且不能再登录
        const disableStudent = await server.request('POST', `/physics-bank-v4/users/${student.user.id}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'disabled' } });
        assert.equal(disableStudent.status, 200);
        const deadMe = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: student.cookie });
        assert.equal(deadMe.status, 401, '禁用后旧会话必须立即失效');
        const deadLogin = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'student_01', password: 'StudentNew12345' } });
        assert.equal(deadLogin.status, 401);

        // 启用后重置密码：204；旧密码失效、新密码登录 + mustChangePassword
        const enable = await server.request('POST', `/physics-bank-v4/users/${student.user.id}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'active' } });
        assert.equal(enable.status, 200);
        const reset = await server.request('POST', `/physics-bank-v4/users/${student.user.id}/reset-password`, { cookie: admin.cookie, csrf: admin.csrf, body: { newPassword: 'ResetPass12345' } });
        assert.equal(reset.status, 204);
        const oldLogin = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'student_01', password: 'StudentNew12345' } });
        assert.equal(oldLogin.status, 401);
        const newLogin = await server.login('student_01', 'ResetPass12345');
        assert.equal(newLogin.mustChangePassword, true);

        // 改名字
        const renamed = await server.request('PATCH', `/physics-bank-v4/users/${student.user.id}`, { cookie: admin.cookie, csrf: admin.csrf, body: { displayName: '李同学改' } });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.json.data.displayName, '李同学改');

        // 登出：204，之后 cookie 失效
        const logout = await server.request('POST', '/physics-bank-v4/auth/logout', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(logout.status, 204);
        const afterLogout = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: teacher.cookie });
        assert.equal(afterLogout.status, 401);

        // 审计文件：有事件、无任何口令
        const auditDir = path.join(server.stateDir, 'audit');
        const files = fs.readdirSync(auditDir).filter((name) => name.endsWith('.jsonl'));
        assert.ok(files.length >= 1);
        const auditText = files.map((name) => fs.readFileSync(path.join(auditDir, name), 'utf8')).join('');
        for (const action of ['login.success', 'user.created', 'teacher.settings.updated', 'user.status', 'user.reset_password', 'logout', 'password.changed']) {
            assert.ok(auditText.includes(`"action":"${action}"`), `审计缺事件 ${action}`);
        }
        for (const secret of ['AdminPass12345', 'AdminNew12345', 'Teacher12345', 'TeacherNew12345', 'Student12345', 'ResetPass12345']) {
            assert.equal(auditText.includes(secret), false, `审计不得含口令 ${secret}`);
        }
    } finally {
        await server.close();
    }
});

test('CSRF（浏览器特征必查、进程内自请求放行）与登录限流 429', async () => {
    const server = await startTestServer();
    try {
        const admin = await adminSession(server);

        // 浏览器特征（Origin）缺令牌 → CSRF_INVALID
        const noToken = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie,
            headers: { origin: server.base },
            body: { username: 'csrf_user', displayName: '测试', role: 'teacher', initialPassword: 'Teacher12345' }
        });
        assert.equal(noToken.status, 403);
        assert.equal(noToken.json.error.code, 'CSRF_INVALID');
        // 错令牌 → 403（即使无 Origin）
        const wrongToken = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie,
            csrf: 'this-is-not-the-token',
            body: { username: 'csrf_user2', displayName: '测试', role: 'teacher', initialPassword: 'Teacher12345' }
        });
        assert.equal(wrongToken.status, 403);
        assert.equal(wrongToken.json.error.code, 'CSRF_INVALID');

        // 进程内自请求（有 Cookie，无 Origin/Sec-Fetch-Site，无 CSRF 头）→ 放行
        const v2Items = await server.request('GET', '/physics-bank-v2/items?page=1&pageSize=2&include=texts', { cookie: admin.cookie });
        assert.equal(v2Items.status, 200, `v2 聚合接口（内部自请求 POST item-texts）应放行：${v2Items.text.slice(0, 200)}`);
        assert.ok(v2Items.json && v2Items.json.ok === true);
        const internalPost = await server.request('POST', '/physics-bank-v2/selection/resolve', { cookie: admin.cookie, body: { ids: [] } });
        assert.notEqual(internalPost.status, 403, '无法浏览器特征的内部 POST 不应被 CSRF 拦');

        // 带上正确令牌的浏览器请求 → 放行
        const okCreate = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie,
            csrf: admin.csrf,
            headers: { origin: server.base },
            body: { username: 'csrf_ok', displayName: '正常', role: 'teacher', initialPassword: 'Teacher12345' }
        });
        assert.equal(okCreate.status, 201);

        // 限流：同一用户名连续 10 次错密码 → 401；第 11 次 → 429 + Retry-After
        for (let i = 0; i < 10; i += 1) {
            const res = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'ratelimit_user', password: 'wrong-password-1' } });
            assert.equal(res.status, 401, `第 ${i + 1} 次应为 401`);
        }
        const limited = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'ratelimit_user', password: 'wrong-password-1' } });
        assert.equal(limited.status, 429);
        assert.equal(limited.json.error.code, 'RATE_LIMITED');
        assert.ok(Number(limited.headers['retry-after']) >= 1, '应带 Retry-After');
        // 换一个用户名不受影响
        const other = await server.request('POST', '/physics-bank-v4/auth/login', { body: { username: 'admin', password: 'wrong-password-1' } });
        assert.equal(other.status, 401);
    } finally {
        await server.close();
    }
});

test('公开静态资源与登录页注入：无需登录可取壳与 v4 资源；带令牌的数据接口仍需登录', async () => {
    const server = await startTestServer();
    try {
        const html = await server.request('GET', '/physics-bank-v2/');
        assert.equal(html.status, 200);
        assert.ok(html.text.includes('/physics-bank-v4/assets/v4-auth.js'), 'index.html 应注入 v4-auth.js');
        const asset = await server.request('GET', '/physics-bank-v4/assets/v4-auth.js');
        assert.equal(asset.status, 200);
        assert.match(asset.headers['content-type'], /javascript/);
        assert.ok(asset.text.includes('v4-auth') || asset.text.includes('auth/login'));
        const css = await server.request('GET', '/physics-bank-v4/assets/v4.css');
        assert.equal(css.status, 200);
        const app = await server.request('GET', '/physics-bank-v2/assets/app.js');
        assert.equal(app.status, 200);
        // 资源目录穿越被拒
        const traversal = await server.request('GET', '/physics-bank-v4/assets/%2e%2e%2fconfig%2fload.mjs');
        assert.equal(traversal.status, 404);
        const unknown = await server.request('GET', '/physics-bank-v4/assets/nope.js');
        assert.equal(unknown.status, 404);
        // 数据接口匿名 → 401
        const anon = await server.request('GET', '/physics-bank/items?page=1&pageSize=2');
        assert.equal(anon.status, 401);
        assert.equal(anon.json.error.code, 'UNAUTHENTICATED');
        // 未登录时 v2 静态壳可读，但 v2 features 需登录
        const featuresAnon = await server.request('GET', '/physics-bank-v2/features');
        assert.equal(featuresAnon.status, 401);
    } finally {
        await server.close();
    }
});
