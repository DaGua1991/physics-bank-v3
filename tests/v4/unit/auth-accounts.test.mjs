import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AccountError, createAccounts } from '../../../runtime/v4/auth/accounts.mjs';
import { createSessions } from '../../../runtime/v4/auth/sessions.mjs';

function tmpState() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'v4-accounts-'));
}

function newAccounts(stateDir, options = {}) {
    return createAccounts({ stateDir, initialPasswordEnv: options.initialPasswordEnv ?? '' });
}

test('首启：生成 admin 与 0600 初始口令文件；重复 bootstrap 不重建', () => {
    const stateDir = tmpState();
    const accounts = newAccounts(stateDir, { initialPasswordEnv: 'AdminPass12345' });
    const boot = accounts.bootstrap();
    assert.equal(boot.created, true);
    assert.equal(boot.username, 'admin');
    const usersFile = path.join(stateDir, 'accounts', 'users.json');
    const pwFile = path.join(stateDir, 'accounts', 'initial-admin-password.txt');
    assert.equal(fs.statSync(usersFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(pwFile).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(pwFile, 'utf8').trim(), 'AdminPass12345');

    const admin = accounts.findByUsername('admin');
    assert.equal(admin.role, 'admin');
    assert.equal(admin.mustChangePassword, true);
    assert.ok(accounts.verifyCredentials('admin', 'AdminPass12345'));
    assert.equal(accounts.verifyCredentials('admin', 'wrong-pass-1'), null);
    assert.equal(accounts.verifyCredentials('nobody', 'AdminPass12345'), null);

    const again = newAccounts(stateDir, { initialPasswordEnv: 'Other1234567' }).bootstrap();
    assert.equal(again.created, false);
});

test('口令不合规的 PB4_ADMIN_INITIAL_PASSWORD 直接拒绝', () => {
    const accounts = newAccounts(tmpState(), { initialPasswordEnv: 'weak' });
    assert.throws(() => accounts.bootstrap(), (error) => error instanceof AccountError && error.code === 'INTERNAL');
});

test('创建用户：角色/老师/重名/弱口令校验；publicView 不含密码哈希', () => {
    const stateDir = tmpState();
    const accounts = newAccounts(stateDir, { initialPasswordEnv: 'AdminPass12345' });
    accounts.bootstrap();

    const teacher = accounts.create({ username: 'teacher_01', displayName: '张老师', role: 'teacher', initialPassword: 'Teacher12345', createdBy: 'U-00001' });
    assert.equal(teacher.role, 'teacher');
    assert.equal(teacher.studentAnswerAccess, false);

    const student = accounts.create({ username: 'stu_01', displayName: '李同学', role: 'student', teacherId: teacher.id, initialPassword: 'Student12345' });
    assert.equal(student.teacherId, teacher.id);
    assert.equal(student.studentAnswerAccess, undefined);
    assert.equal(accounts.teacherOf(student).id, teacher.id);

    const expectError = (fn, status, code) => assert.throws(fn, (error) => error instanceof AccountError && error.status === status && error.code === code);
    expectError(() => accounts.create({ username: 'stu_02', displayName: '无老师', role: 'student', initialPassword: 'Student12345' }), 400, 'VALIDATION_FAILED');
    expectError(() => accounts.create({ username: 'stu_03', displayName: '错老师', role: 'student', teacherId: 'U-00001', initialPassword: 'Student12345' }), 400, 'VALIDATION_FAILED');
    expectError(() => accounts.create({ username: 'TEACHER_01', displayName: '重名', role: 'teacher', initialPassword: 'Teacher12345' }), 409, 'ALREADY_EXISTS');
    expectError(() => accounts.create({ username: 'weak_user', displayName: '弱口令', role: 'teacher', initialPassword: '123' }), 400, 'VALIDATION_FAILED');
    expectError(() => accounts.create({ username: 'x', displayName: '短名', role: 'teacher', initialPassword: 'Teacher12345' }), 400, 'VALIDATION_FAILED');

    const view = accounts.publicView(student, { withCounts: true });
    assert.equal(view.teacherName, '张老师');
    assert.equal('passwordHash' in view, false);
    assert.equal(JSON.stringify(view).includes('scrypt'), false);

    const teacherView = accounts.publicView(teacher, { withCounts: true });
    assert.equal(teacherView.studentCount, 1);
    assert.equal(teacherView.studentAnswerAccess, false);
});

test('最后启用管理员保护：不能禁用/降级；第二个 admin 后可操作', () => {
    const stateDir = tmpState();
    const accounts = newAccounts(stateDir, { initialPasswordEnv: 'AdminPass12345' });
    accounts.bootstrap();
    const admin = accounts.findByUsername('admin');
    assert.throws(() => accounts.setStatus(admin.id, 'disabled'), (error) => error.code === 'LAST_ADMIN');
    assert.throws(() => accounts.update(admin.id, { role: 'teacher' }), (error) => error.code === 'LAST_ADMIN');

    const second = accounts.create({ username: 'admin2', displayName: '管理员2', role: 'admin', initialPassword: 'Admin2Pass123' });
    assert.equal(accounts.activeAdminCount(), 2);
    const disabled = accounts.setStatus(admin.id, 'disabled');
    assert.equal(disabled.status, 'disabled');
    assert.ok(disabled.sessionVersion >= 2, '禁用应让 sessionVersion+1');
    assert.equal(accounts.verifyCredentials('admin', 'AdminPass12345'), null, '禁用账号不能登录');
    assert.equal(accounts.activeAdminCount(), 1);
    // 另一个管理员仍受保护
    assert.throws(() => accounts.setStatus(second.id, 'disabled'), (error) => error.code === 'LAST_ADMIN');
});

test('改密/重置：清 mustChangePassword、删初始口令文件、旧密码不得复用', () => {
    const stateDir = tmpState();
    const accounts = newAccounts(stateDir, { initialPasswordEnv: 'AdminPass12345' });
    accounts.bootstrap();
    const admin = accounts.findByUsername('admin');
    const pwFile = path.join(stateDir, 'accounts', 'initial-admin-password.txt');
    assert.equal(fs.existsSync(pwFile), true);

    assert.throws(() => accounts.changePassword(admin.id, 'wrong-old', 'NewPass123456'), (error) => error.code === 'VALIDATION_FAILED');
    assert.throws(() => accounts.changePassword(admin.id, 'AdminPass12345', 'AdminPass12345'), (error) => /不得与旧密码相同/.test(error.message));
    assert.throws(() => accounts.changePassword(admin.id, 'AdminPass12345', 'short'), (error) => error.code === 'VALIDATION_FAILED');

    const updated = accounts.changePassword(admin.id, 'AdminPass12345', 'NewAdmin12345');
    assert.equal(updated.mustChangePassword, false);
    assert.ok(updated.sessionVersion >= 2);
    assert.equal(fs.existsSync(pwFile), false, '首次改密后应删除初始口令文件');
    assert.ok(accounts.verifyCredentials('admin', 'NewAdmin12345'));
    assert.equal(accounts.verifyCredentials('admin', 'AdminPass12345'), null);

    const reset = accounts.resetPassword(admin.id, 'Reset1234567');
    assert.equal(reset.mustChangePassword, true);
    assert.ok(reset.sessionVersion >= 3);
});

test('教师统一开关：只有 teacher 可设，学生与管理员拒绝', () => {
    const stateDir = tmpState();
    const accounts = newAccounts(stateDir, { initialPasswordEnv: 'AdminPass12345' });
    accounts.bootstrap();
    const teacher = accounts.create({ username: 'teacher_1', displayName: '老师', role: 'teacher', initialPassword: 'Teacher12345' });
    const student = accounts.create({ username: 'student_1', displayName: '学生', role: 'student', teacherId: teacher.id, initialPassword: 'Student12345' });
    const on = accounts.setTeacherAnswerAccess(teacher.id, true);
    assert.equal(on.studentAnswerAccess, true);
    assert.equal(accounts.getById(teacher.id).studentAnswerAccess, true);
    assert.throws(() => accounts.setTeacherAnswerAccess(student.id, true), (error) => error.code === 'VALIDATION_FAILED');
    // 教师被禁用后其学生 teacherOf 仍指向老师，但状态非 active（由投影判定）
    accounts.setStatus(teacher.id, 'disabled');
    assert.equal(accounts.teacherOf(student).status, 'disabled');
});

test('会话：签发/校验/过期（闲置与绝对）/单用户上限/吊销/持久化', () => {
    const stateDir = tmpState();
    let current = 1_000_000;
    const sessions = createSessions({ stateDir, idleMs: 1000, absoluteMs: 5000, maxPerUser: 2, now: () => current });
    const user = { id: 'U-00001', sessionVersion: 1 };

    const s1 = sessions.create(user);
    assert.equal(sessions.resolve(s1.sid).uid, 'U-00001');
    assert.ok(s1.csrfToken.length > 20);
    const raw = fs.readFileSync(path.join(stateDir, 'accounts', 'sessions.json'), 'utf8');
    assert.equal(raw.includes(s1.sid), false, '落盘不得存明文 sid');
    assert.ok(raw.includes('sidHash'));

    // 闲置过期
    current += 1001;
    assert.equal(sessions.resolve(s1.sid), null);

    // 绝对过期（持续 touch 也挡不住 absolute）
    const s2 = sessions.create(user);
    for (let i = 0; i < 6; i += 1) {
        current += 900;
        const live = sessions.resolve(s2.sid);
        if (live) sessions.touch(live);
    }
    assert.equal(sessions.resolve(s2.sid), null);

    // 单用户上限 2：第 3 个挤掉最旧
    const a = sessions.create(user);
    const b = sessions.create(user);
    const c = sessions.create(user);
    assert.equal(sessions.resolve(a.sid), null, '最旧会话被淘汰');
    assert.ok(sessions.resolve(b.sid));
    assert.ok(sessions.resolve(c.sid));
    assert.equal(sessions.countForUser('U-00001'), 2);

    // 吊销全部
    assert.equal(sessions.destroyAllForUser('U-00001'), 2);
    assert.equal(sessions.countForUser('U-00001'), 0);

    // 重新加载持久化
    const s3 = sessions.create(user);
    const reopened = createSessions({ stateDir, idleMs: 1000, absoluteMs: 5000, maxPerUser: 2, now: () => current });
    assert.ok(reopened.resolve(s3.sid), '重新加载后旧会话应仍可解析');
});
