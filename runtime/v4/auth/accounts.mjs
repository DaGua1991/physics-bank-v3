/**
 * 账号库（M2）：<stateDir>/accounts/users.json（0600、原子写、旧文件留 .bak）。
 * 字段与规则见技术文档 §3.3 / §5.3：scrypt 哈希、不能禁用/降级最后一个启用管理员、学生必挂所属老师。
 */
import fs from 'node:fs';
import path from 'node:path';

import { generateInitialPassword, hashPassword, passwordPolicyError, usernameError, verifyPassword } from './passwords.mjs';

export const ROLES = ['admin', 'teacher', 'student'];
const INITIAL_PASSWORD_FILE = 'initial-admin-password.txt';
// 固定的假哈希：用户不存在时也做一次 scrypt，避免按耗时枚举用户名
const DUMMY_HASH = hashPassword('dummy-password-for-timing-0');

export class AccountError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

function writeAtomicJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.bak`); } catch { /* bak 失败不影响主写 */ }
    }
    fs.renameSync(temp, file);
}

export function createAccounts({ stateDir, now = () => new Date(), log = () => {}, initialPasswordEnv = '' }) {
    const dir = path.join(stateDir, 'accounts');
    const usersFile = path.join(dir, 'users.json');
    const initialPasswordFile = path.join(dir, INITIAL_PASSWORD_FILE);
    /** @type {Map<string, object>} */
    let byId = new Map();

    function isoNow() {
        return now().toISOString();
    }

    function load() {
        try {
            const raw = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
            const list = Array.isArray(raw) ? raw : Array.isArray(raw?.users) ? raw.users : [];
            byId = new Map(list.filter((user) => user && typeof user.id === 'string').map((user) => [user.id, user]));
        } catch {
            byId = new Map();
        }
    }

    function persist() {
        writeAtomicJson(usersFile, { users: [...byId.values()] });
    }

    function nextUserId() {
        let max = 0;
        for (const id of byId.keys()) {
            const match = /^U-(\d+)$/.exec(id);
            if (match) max = Math.max(max, Number(match[1]));
        }
        return `U-${String(max + 1).padStart(5, '0')}`;
    }

    function activeAdminCount() {
        let count = 0;
        for (const user of byId.values()) if (user.role === 'admin' && user.status === 'active') count += 1;
        return count;
    }

    function requireUser(id) {
        const user = byId.get(String(id));
        if (!user) throw new AccountError(404, 'NOT_FOUND', '用户不存在');
        return user;
    }

    function requireUsernameFree(username, exceptId = null) {
        const lower = String(username).toLowerCase();
        for (const user of byId.values()) {
            if (user.id !== exceptId && user.username.toLowerCase() === lower) {
                throw new AccountError(409, 'ALREADY_EXISTS', '用户名已存在');
            }
        }
    }

    function requireTeacher(teacherId) {
        const teacher = byId.get(String(teacherId ?? ''));
        if (!teacher || teacher.role !== 'teacher') {
            throw new AccountError(400, 'VALIDATION_FAILED', '所属老师不存在或不是教师角色', { field: 'teacherId' });
        }
        if (teacher.status !== 'active') {
            throw new AccountError(400, 'VALIDATION_FAILED', '所属老师已被禁用', { field: 'teacherId' });
        }
        return teacher;
    }

    /** 首启引导：空库时建 admin 并生成初始口令文件（0600）。 */
    function bootstrap() {
        load();
        if (byId.size > 0) return { created: false };
        let password = generateInitialPassword(14);
        if (initialPasswordEnv) {
            const policyError = passwordPolicyError(initialPasswordEnv);
            if (policyError) throw new AccountError(500, 'INTERNAL', `PB4_ADMIN_INITIAL_PASSWORD 不符合密码策略：${policyError}`);
            password = initialPasswordEnv;
        }
        const nowIso = isoNow();
        const admin = {
            id: 'U-00001',
            username: 'admin',
            displayName: '管理员',
            role: 'admin',
            status: 'active',
            passwordHash: hashPassword(password),
            mustChangePassword: true,
            sessionVersion: 1,
            teacherId: null,
            studentAnswerAccess: false,
            createdAt: nowIso,
            createdBy: 'system',
            updatedAt: nowIso,
            lastLoginAt: null
        };
        byId.set(admin.id, admin);
        persist();
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(initialPasswordFile, `${password}\n`, { encoding: 'utf8', mode: 0o600 });
        log(`[v4-auth] 已生成初始管理员口令（仅首启一次），见文件：${initialPasswordFile}`);
        return { created: true, username: 'admin', passwordFile: initialPasswordFile };
    }

    function list({ role, status, q } = {}) {
        const keyword = String(q ?? '').trim().toLowerCase();
        return [...byId.values()]
            .filter((user) => (role ? user.role === role : true))
            .filter((user) => (status ? user.status === status : true))
            .filter((user) => (keyword ? `${user.username} ${user.displayName}`.toLowerCase().includes(keyword) : true))
            .sort((a, b) => a.id.localeCompare(b.id));
    }

    function create({ username, displayName, role, teacherId, initialPassword, createdBy }) {
        const name = String(username ?? '').trim();
        const nameError = usernameError(name);
        if (nameError) throw new AccountError(400, 'VALIDATION_FAILED', nameError, { field: 'username' });
        const display = String(displayName ?? '').trim();
        if (display.length < 1 || display.length > 32) throw new AccountError(400, 'VALIDATION_FAILED', 'displayName 需为 1–32 字', { field: 'displayName' });
        if (!ROLES.includes(role)) throw new AccountError(400, 'VALIDATION_FAILED', 'role 只能是 admin/teacher/student', { field: 'role' });
        const policyError = passwordPolicyError(initialPassword);
        if (policyError) throw new AccountError(400, 'VALIDATION_FAILED', policyError, { field: 'initialPassword' });
        requireUsernameFree(name);

        let teacher = null;
        if (role === 'student') {
            if (!teacherId) throw new AccountError(400, 'VALIDATION_FAILED', '学生账号必须指定所属老师', { field: 'teacherId' });
            teacher = requireTeacher(teacherId);
        }

        const nowIso = isoNow();
        const user = {
            id: nextUserId(),
            username: name,
            displayName: display,
            role,
            status: 'active',
            passwordHash: hashPassword(String(initialPassword)),
            mustChangePassword: true,
            sessionVersion: 1,
            teacherId: teacher ? teacher.id : null,
            studentAnswerAccess: role === 'teacher' ? false : undefined,
            createdAt: nowIso,
            createdBy: createdBy ?? 'system',
            updatedAt: nowIso,
            lastLoginAt: null
        };
        if (user.studentAnswerAccess === undefined) delete user.studentAnswerAccess;
        byId.set(user.id, user);
        persist();
        return user;
    }

    function update(id, patch = {}) {
        const user = requireUser(id);
        const next = { ...user };
        if (patch.displayName !== undefined) {
            const display = String(patch.displayName ?? '').trim();
            if (display.length < 1 || display.length > 32) throw new AccountError(400, 'VALIDATION_FAILED', 'displayName 需为 1–32 字', { field: 'displayName' });
            next.displayName = display;
        }
        if (patch.role !== undefined) {
            if (!ROLES.includes(patch.role)) throw new AccountError(400, 'VALIDATION_FAILED', 'role 只能是 admin/teacher/student', { field: 'role' });
            if (user.role === 'admin' && patch.role !== 'admin' && user.status === 'active' && activeAdminCount() <= 1) {
                throw new AccountError(409, 'LAST_ADMIN', '不能降级最后一个启用的管理员');
            }
            if (patch.role !== user.role) {
                next.role = patch.role;
                if (patch.role === 'teacher') {
                    next.studentAnswerAccess = user.studentAnswerAccess === true;
                    next.teacherId = null;
                } else if (patch.role === 'student') {
                    delete next.studentAnswerAccess;
                } else if (patch.role === 'admin') {
                    delete next.studentAnswerAccess;
                    next.teacherId = null;
                }
            }
        }
        const nextRole = next.role;
        if (nextRole === 'student') {
            const teacherId = patch.teacherId !== undefined ? patch.teacherId : next.teacherId;
            if (!teacherId) throw new AccountError(400, 'VALIDATION_FAILED', '学生账号必须指定所属老师', { field: 'teacherId' });
            const teacher = requireTeacher(teacherId);
            next.teacherId = teacher.id;
        } else if (patch.teacherId !== undefined && patch.teacherId !== null) {
            throw new AccountError(400, 'VALIDATION_FAILED', '只有学生账号可以设置所属老师', { field: 'teacherId' });
        }
        next.updatedAt = isoNow();
        byId.set(next.id, next);
        persist();
        return next;
    }

    function setStatus(id, status) {
        if (status !== 'active' && status !== 'disabled') {
            throw new AccountError(400, 'VALIDATION_FAILED', 'status 只能是 active/disabled', { field: 'status' });
        }
        const user = requireUser(id);
        if (user.status === status) return user;
        if (status === 'disabled') {
            if (user.role === 'admin' && user.status === 'active' && activeAdminCount() <= 1) {
                throw new AccountError(409, 'LAST_ADMIN', '不能禁用最后一个启用的管理员');
            }
            // 禁用：sessionVersion+1 → 全部旧会话立即失效
            user.sessionVersion = (Number(user.sessionVersion) || 1) + 1;
        }
        user.status = status;
        user.updatedAt = isoNow();
        byId.set(user.id, user);
        persist();
        return user;
    }

    function resetPassword(id, newPassword) {
        const user = requireUser(id);
        const policyError = passwordPolicyError(newPassword);
        if (policyError) throw new AccountError(400, 'VALIDATION_FAILED', policyError, { field: 'newPassword' });
        user.passwordHash = hashPassword(String(newPassword));
        user.mustChangePassword = true;
        user.sessionVersion = (Number(user.sessionVersion) || 1) + 1;
        user.updatedAt = isoNow();
        byId.set(user.id, user);
        persist();
        return user;
    }

    function changePassword(id, oldPassword, newPassword) {
        const user = requireUser(id);
        if (!verifyPassword(String(oldPassword ?? ''), user.passwordHash)) {
            throw new AccountError(400, 'VALIDATION_FAILED', '原密码不正确', { field: 'oldPassword' });
        }
        const policyError = passwordPolicyError(newPassword);
        if (policyError) throw new AccountError(400, 'VALIDATION_FAILED', policyError, { field: 'newPassword' });
        if (verifyPassword(String(newPassword), user.passwordHash)) {
            throw new AccountError(400, 'VALIDATION_FAILED', '新密码不得与旧密码相同', { field: 'newPassword' });
        }
        user.passwordHash = hashPassword(String(newPassword));
        user.mustChangePassword = false;
        user.sessionVersion = (Number(user.sessionVersion) || 1) + 1;
        user.updatedAt = isoNow();
        byId.set(user.id, user);
        persist();
        // 初始口令文件在首次改密成功后删除（若是同一个人）
        if (user.username === 'admin') {
            try { fs.rmSync(initialPasswordFile, { force: true }); } catch { /* ignore */ }
        }
        return user;
    }

    /** 校验用户名+口令（统一失败口径，防枚举；含禁用账号一律失败）。 */
    function verifyCredentials(username, password) {
        const name = String(username ?? '').trim().toLowerCase();
        let found = null;
        for (const user of byId.values()) if (user.username.toLowerCase() === name) { found = user; break; }
        const okPassword = verifyPassword(String(password ?? ''), found ? found.passwordHash : DUMMY_HASH);
        if (!found || !okPassword || found.status !== 'active') return null;
        return found;
    }

    function touchLogin(id) {
        const user = byId.get(String(id));
        if (!user) return null;
        user.lastLoginAt = isoNow();
        byId.set(user.id, user);
        try { persist(); } catch (error) { log(`[v4-auth] lastLoginAt 落盘失败：${String(error?.message ?? error)}`); }
        return user;
    }

    function setTeacherAnswerAccess(teacherId, value) {
        const user = requireUser(teacherId);
        if (user.role !== 'teacher') throw new AccountError(400, 'VALIDATION_FAILED', '只有教师账号有该开关');
        user.studentAnswerAccess = value === true;
        user.updatedAt = isoNow();
        byId.set(user.id, user);
        persist();
        return user;
    }

    /** 供展开学生组（若教师被删除/降级，其学生视为无老师）。 */
    function studentsOf(teacherId) {
        return [...byId.values()].filter((user) => user.role === 'student' && user.teacherId === teacherId);
    }

    /** 学生的所属老师对象（须同时满足：存在、教师角色；启用状态由调用方判定）。 */
    function teacherOf(student) {
        if (!student || student.role !== 'student' || !student.teacherId) return null;
        const teacher = byId.get(student.teacherId);
        return teacher && teacher.role === 'teacher' ? teacher : null;
    }

    function publicView(user, { withCounts = false } = {}) {
        if (!user) return null;
        const view = {
            id: user.id,
            username: user.username,
            displayName: user.displayName,
            role: user.role,
            status: user.status,
            teacherId: user.teacherId ?? null,
            mustChangePassword: Boolean(user.mustChangePassword),
            createdAt: user.createdAt ?? null,
            updatedAt: user.updatedAt ?? null,
            lastLoginAt: user.lastLoginAt ?? null
        };
        if (user.role === 'teacher') view.studentAnswerAccess = Boolean(user.studentAnswerAccess);
        if (withCounts) {
            if (user.role === 'student' && user.teacherId) {
                const teacher = byId.get(user.teacherId);
                view.teacherName = teacher ? teacher.displayName : null;
            }
            if (user.role === 'teacher') view.studentCount = studentsOf(user.id).length;
        }
        return view;
    }

    function getById(id) {
        return byId.get(String(id)) ?? null;
    }

    function findByUsername(username) {
        const lower = String(username ?? '').trim().toLowerCase();
        for (const user of byId.values()) if (user.username.toLowerCase() === lower) return user;
        return null;
    }

    load();

    return {
        dir,
        usersFile,
        initialPasswordFile,
        bootstrap,
        list,
        create,
        update,
        setStatus,
        resetPassword,
        changePassword,
        verifyCredentials,
        touchLogin,
        setTeacherAnswerAccess,
        studentsOf,
        teacherOf,
        publicView,
        getById,
        findByUsername,
        activeAdminCount,
        reload: load
    };
}
