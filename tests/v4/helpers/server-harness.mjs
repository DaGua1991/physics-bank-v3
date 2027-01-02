/**
 * M2 集成测试用的服务器夹具：临时数据根 + 临时配置 + 子进程起真服务（独立端口），提供登录/Cookie/CSRF 便捷方法。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sampleItems, writeQuestion } from './bank-fixture.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const ADMIN_INITIAL_PASSWORD = 'AdminPass12345';

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

export async function startTestServer({ withV4 = true, items = sampleItems(), adminPassword = ADMIN_INITIAL_PASSWORD, env: extraEnv = {}, withoutBankRootEnv = false } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-srv-'));
    const dataRoot = path.join(tmp, 'data');
    const stateDir = path.join(tmp, 'state');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    for (const item of items) writeQuestion(dataRoot, item);
    const port = await freePort();
    const configFile = path.join(tmp, 'config.local.json');
    fs.writeFileSync(configFile, JSON.stringify({
        dataRoot,
        stateDir,
        host: '127.0.0.1',
        port,
        exportConcurrency: 2,
        logLevel: 'info'
    }, null, 2), { mode: 0o600 });

    const env = {
        ...process.env,
        PB3_STATE_DIR: stateDir,
        DSH_HOME: path.join(stateDir, 'dsh'),
        PHYSICS_BANK_ROOT: dataRoot,
        PB_PORT: String(port),
        ...extraEnv
    };
    // 复现生产 service.sh 的启法：不显式给 PHYSICS_BANK_ROOT（由 server.cjs 从 v4 配置注入）
    if (withoutBankRootEnv) delete env.PHYSICS_BANK_ROOT;
    delete env.PB_CONFIG;
    delete env.PB_V4_DEV_GUARD;
    delete env.PB_PROD_DATA_ROOT;
    delete env.PB4_ADMIN_INITIAL_PASSWORD;
    if (withV4) {
        env.PB_V4 = '1';
        env.PB_CONFIG = configFile;
        env.PB_DATA_ROOT = dataRoot;
        env.PB_STATE_DIR = stateDir;
        if (adminPassword) env.PB4_ADMIN_INITIAL_PASSWORD = adminPassword;
    } else {
        delete env.PB_V4;
        delete env.PB_DATA_ROOT;
        delete env.PB_STATE_DIR;
    }

    const child = spawn(process.execPath, [path.join(ROOT, 'runtime', 'server.cjs'), `--port=${port}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    child.stdout.on('data', (chunk) => { logs += chunk; if (logs.length > 200000) logs = logs.slice(-100000); });
    child.stderr.on('data', (chunk) => { logs += chunk; if (logs.length > 200000) logs = logs.slice(-100000); });

    const base = `http://127.0.0.1:${port}`;

    function request(method, urlPath, { cookie, csrf, body, headers = {} } = {}) {
        return new Promise((resolve, reject) => {
            const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
            const finalHeaders = { ...headers };
            if (payload) {
                finalHeaders['content-type'] = 'application/json';
                finalHeaders['content-length'] = String(payload.length);
            }
            if (cookie) finalHeaders.cookie = cookie;
            if (csrf) finalHeaders['x-csrf-token'] = csrf;
            const req = http.request(`${base}${urlPath}`, { method, headers: finalHeaders }, (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json = null;
                    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
                    const setCookie = res.headers['set-cookie'];
                    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie || '';
                    const sidMatch = /pb4_sid=([^;]*)/.exec(cookieHeader);
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        text,
                        json,
                        setCookie: cookieHeader,
                        sidCookie: sidMatch && sidMatch[1] ? `pb4_sid=${sidMatch[1]}` : null
                    });
                });
            });
            req.setTimeout(30000, () => req.destroy(new Error('timeout')));
            req.on('error', reject);
            if (payload) req.write(payload);
            req.end();
        });
    }

    async function waitReady(timeoutMs = 30000) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            try {
                const res = await request('GET', withV4 ? '/physics-bank-v4/health' : '/healthz');
                if (res.status === 200) {
                    if (!withV4) return;
                    if (res.json && res.json.indexReady) return;
                }
            } catch { /* 还没起来 */ }
            if (Date.now() > deadline) throw new Error(`server 未就绪，日志：\n${logs.slice(-2000)}`);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }

    async function login(username, password) {
        const res = await request('POST', '/physics-bank-v4/auth/login', { body: { username, password } });
        if (res.status !== 200 || !res.json || res.json.ok !== true) {
            throw new Error(`登录失败 ${username}: ${res.status} ${res.text.slice(0, 200)}`);
        }
        return { cookie: res.sidCookie, csrf: res.json.data.csrfToken, user: res.json.data.user, mustChangePassword: res.json.data.mustChangePassword, response: res };
    }

    async function loginAndChangePassword(username, initialPassword, newPassword) {
        const first = await login(username, initialPassword);
        if (!first.mustChangePassword) return first;
        const changed = await request('POST', '/physics-bank-v4/auth/change-password', {
            cookie: first.cookie,
            csrf: first.csrf,
            body: { oldPassword: initialPassword, newPassword }
        });
        if (changed.status !== 200) throw new Error(`改密失败 ${username}: ${changed.status} ${changed.text.slice(0, 200)}`);
        return { cookie: changed.sidCookie, csrf: changed.json.data.csrfToken, user: first.user, mustChangePassword: false };
    }

    await waitReady();

    return {
        port,
        base,
        tmp,
        dataRoot,
        stateDir,
        request,
        login,
        loginAndChangePassword,
        logs: () => logs,
        async close() {
            child.kill('SIGKILL');
            await new Promise((resolve) => setTimeout(resolve, 80));
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    };
}

/** 管理员的完整会话（已改密：AdminNew12345）。 */
export async function adminSession(server, newPassword = 'AdminNew12345') {
    const session = await server.loginAndChangePassword('admin', ADMIN_INITIAL_PASSWORD, newPassword);
    return { ...session, password: newPassword };
}

/** 造一套 base 数据：admin + teacher_01 + student_01（学生挂 teacher_01），全部已完成首次改密。 */
export async function seedUsers(server) {
    const admin = await adminSession(server);
    const createdTeacher = await server.request('POST', '/physics-bank-v4/users', {
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: { username: 'teacher_01', displayName: '张老师', role: 'teacher', initialPassword: 'Teacher12345' }
    });
    if (createdTeacher.status !== 201) throw new Error(`创建教师失败 ${createdTeacher.status} ${createdTeacher.text}`);
    const teacherId = createdTeacher.json.data.id;
    const createdStudent = await server.request('POST', '/physics-bank-v4/users', {
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: { username: 'student_01', displayName: '李同学', role: 'student', teacherId, initialPassword: 'Student12345' }
    });
    if (createdStudent.status !== 201) throw new Error(`创建学生失败 ${createdStudent.status} ${createdStudent.text}`);
    const studentId = createdStudent.json.data.id;
    const teacher = await server.loginAndChangePassword('teacher_01', 'Teacher12345', 'TeacherNew12345');
    const student = await server.loginAndChangePassword('student_01', 'Student12345', 'StudentNew12345');
    return { admin, teacher, student, teacherId, studentId };
}
