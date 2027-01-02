import test from 'node:test';
import assert from 'node:assert/strict';

import { generateInitialPassword, hashPassword, passwordPolicyError, verifyPassword, usernameError } from '../../../runtime/v4/auth/passwords.mjs';
import { createRateLimiter } from '../../../runtime/v4/auth/rate-limit.mjs';

test('scrypt 哈希格式与校验', () => {
    const hash = hashPassword('Abcdef12345');
    assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    assert.equal(verifyPassword('Abcdef12345', hash), true);
    assert.equal(verifyPassword('Abcdef12346', hash), false);
    assert.equal(verifyPassword('', hash), false);
    assert.equal(verifyPassword('whatever', 'not-a-hash'), false);
    assert.equal(verifyPassword('whatever', 'scrypt$x$8$1$a$b'), false);
    // 两次哈希盐不同
    assert.notEqual(hashPassword('Abcdef12345'), hash);
});

test('密码策略：≥10 位且同时含字母与数字', () => {
    assert.equal(passwordPolicyError('Abcdef12345'), null);
    assert.match(passwordPolicyError('Abc12345'), /至少 10 位/);
    assert.match(passwordPolicyError('abcdefghij'), /字母与数字|数字/);
    assert.match(passwordPolicyError('1234567890'), /字母/);
    assert.equal(passwordPolicyError(null) !== null, true);
});

test('初始口令满足策略且去易混字符', () => {
    const pwd = generateInitialPassword(14);
    assert.equal(pwd.length, 14);
    assert.equal(passwordPolicyError(pwd), null);
    assert.equal(/[0O1lI]/.test(pwd), false);
    assert.equal(new Set(Array.from({ length: 20 }, () => generateInitialPassword(14))).size, 20);
});

test('用户名规则', () => {
    assert.equal(usernameError('teacher_01'), null);
    assert.ok(usernameError('ab') !== null); // 太短
    assert.ok(usernameError('含中文') !== null);
    assert.ok(usernameError('a b') !== null);
    assert.equal(usernameError('admin'), null);
});

test('登录限流：第 11 次拒绝并给 Retry-After；成功 reset 后清零', () => {
    let current = 1000000;
    const limiter = createRateLimiter({ limit: 3, windowMs: 10000, now: () => current });
    assert.deepEqual(limiter.hit('k'), { allowed: true, retryAfterSec: 0 });
    assert.equal(limiter.hit('k').allowed, true);
    assert.equal(limiter.hit('k').allowed, true);
    const blocked = limiter.hit('k');
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 10);
    // 另一个 key 不受影响
    assert.equal(limiter.hit('other').allowed, true);
    // 窗口滑过后放行
    current += 10001;
    assert.equal(limiter.hit('k').allowed, true);
    // 成功登录清零
    limiter.reset('k');
    assert.equal(limiter.count('k'), 0);
});
