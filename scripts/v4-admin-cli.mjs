#!/usr/bin/env node
/**
 * v4 运维命令行（M2）：忘记管理员密码或需要新建管理员时在本机使用（需能读 stateDir 文件）。
 * 用法：
 *   node scripts/v4-admin-cli.mjs reset-password --username admin [--password 新口令] [--state-dir DIR]
 *   node scripts/v4-admin-cli.mjs create-admin --username 名称 --display-name 显示名 --password 口令 [--state-dir DIR]
 *   node scripts/v4-admin-cli.mjs list [--state-dir DIR]
 * stateDir 优先级：--state-dir > PB4_STATE_DIR > PB3_STATE_DIR。
 * 口令不给则随机生成并打印一次（不入审计日志）。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createAccounts } from '../runtime/v4/auth/accounts.mjs';
import { createSessions } from '../runtime/v4/auth/sessions.mjs';
import { createAudit } from '../runtime/v4/audit/audit.mjs';
import { generateInitialPassword, passwordPolicyError, usernameError } from '../runtime/v4/auth/passwords.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'help';
function flag(name, fallback = '') {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}
const stateDir = path.resolve(flag('state-dir', process.env.PB4_STATE_DIR || process.env.PB3_STATE_DIR || ''));
if (!stateDir) {
    console.error('缺少 stateDir：请用 --state-dir 指定，或设置 PB4_STATE_DIR / PB3_STATE_DIR');
    process.exit(2);
}

const accounts = createAccounts({ stateDir });
const sessions = createSessions({ stateDir });
const audit = createAudit({ stateDir });

function pickPassword(given) {
    if (given) {
        const error = passwordPolicyError(given);
        if (error) {
            console.error(`口令不合规：${error}`);
            process.exit(2);
        }
        return given;
    }
    return generateInitialPassword(14);
}

if (command === 'reset-password') {
    const username = flag('username');
    const user = accounts.findByUsername(username);
    if (!user) {
        console.error(`用户不存在：${username}`);
        process.exit(1);
    }
    const password = pickPassword(flag('password'));
    accounts.resetPassword(user.id, password);
    const revoked = sessions.destroyAllForUser(user.id);
    audit.write({ actorId: 'cli', actorRole: 'system', action: 'user.reset_password', targetType: 'user', targetId: user.id, summary: `CLI 重置 ${user.username} 的密码`, result: 'ok' });
    console.log(`已重置 ${user.username}（${user.id}）的密码；吊销会话 ${revoked} 个；下次登录必须改密。`);
    if (!flag('password')) console.log(`新口令（仅显示一次）：${password}`);
    process.exit(0);
}

if (command === 'create-admin') {
    const username = flag('username');
    const displayName = flag('display-name', username);
    const nameError = usernameError(username);
    if (nameError) {
        console.error(nameError);
        process.exit(2);
    }
    const password = pickPassword(flag('password'));
    const user = accounts.create({ username, displayName, role: 'admin', initialPassword: password, createdBy: 'cli' });
    audit.write({ actorId: 'cli', actorRole: 'system', action: 'user.created', targetType: 'user', targetId: user.id, summary: `CLI 创建管理员 ${user.username}`, result: 'ok' });
    console.log(`已创建管理员 ${user.username}（${user.id}）；首次登录必须改密。`);
    if (!flag('password')) console.log(`初始口令（仅显示一次）：${password}`);
    process.exit(0);
}

if (command === 'list') {
    for (const user of accounts.list()) {
        console.log(`${user.id}\t${user.username}\t${user.role}\t${user.status}${user.mustChangePassword ? '\t需改密' : ''}`);
    }
    process.exit(0);
}

console.log(`用法：
  node scripts/v4-admin-cli.mjs reset-password --username admin [--password 新口令] [--state-dir DIR]
  node scripts/v4-admin-cli.mjs create-admin --username 名称 --display-name 显示名 [--password 口令] [--state-dir DIR]
  node scripts/v4-admin-cli.mjs list [--state-dir DIR]`);
console.log(`脚本位置：${fileURLToPath(import.meta.url)}`);
