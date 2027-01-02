/**
 * M10 集成：题库 asset 读取收紧（D1）与 TikZ 策略放开（D2）。
 * 非管理员仅允许 scope=bank 且 <题号>/fig/<图片>；q.tex / meta.yml / drafts / staging / preview 一律 403。
 * 管理员不受此限；未登录仍 401。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('M10（D1/D2）：asset 白名单 + TikZ 策略', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);
        const figDir = path.join(server.dataRoot, 'bank', 'TST-2027-0001', 'fig');
        fs.mkdirSync(figDir, { recursive: true });
        fs.writeFileSync(path.join(figDir, 'q1.png'), PNG_1X1);

        const asset = (cookie, query) => server.request('GET', `/physics-bank/asset?${query}`, cookie ? { cookie } : {});

        // 未登录 401
        assert.equal((await asset(null, 'scope=bank&path=TST-2027-0001/q.tex')).status, 401);

        // 学生 / 教师：源文件一律 403
        for (const [name, session] of [['student', student], ['teacher', teacher]]) {
            for (const query of [
                'scope=bank&path=TST-2027-0001/q.tex',
                'scope=bank&path=TST-2027-0001/meta.yml',
                'scope=bank&path=TST-2027-0001/meta.yml.bak-catalog',
                'scope=bank&path=TST-2027-0001/fig/q1.png%00.txt',
                'scope=bank&path=TST-2027-0001/fig/../q.tex',
                'scope=bank&path=..%2F..%2Fetc%2Fpasswd',
                'scope=bank&path=TST-2027-0001/fig/sub/q1.png',
                `scope=drafts&path=TST-2027-0001/fig/q1.png`,
                `scope=staging&path=TST-2027-0001/fig/q1.png`,
                `scope=preview&path=TST-2027-0001/fig/q1.png`
            ]) {
                const res = await asset(session.cookie, query);
                assert.equal(res.status, 403, `${name} 应被拒：${query}（实际 ${res.status}）`);
                assert.equal(res.json?.error?.code, 'FORBIDDEN', `${name} ${query}`);
            }
            // 题图允许读取
            const fig = await asset(session.cookie, 'scope=bank&path=TST-2027-0001/fig/q1.png');
            assert.equal(fig.status, 200, `${name} 题图应可读（实际 ${fig.status}）`);
            assert.equal(String(fig.headers['content-length']), String(PNG_1X1.length), `${name} 题图字节一致`);
        }

        // 学生即使老师打开答案，仍不可读 q.tex（asset 限制与答案开关无关）
        const on = await server.request('PUT', '/physics-bank-v4/teacher/settings', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true }
        });
        assert.equal(on.status, 200);
        assert.equal((await asset(student.cookie, 'scope=bank&path=TST-2027-0001/q.tex')).status, 403, '开关开时学生仍不可读 q.tex');
        assert.equal((await asset(student.cookie, 'scope=bank&path=TST-2027-0001/fig/q1.png')).status, 200, '开关开时题图仍可读');

        // 管理员不受限
        const adminTex = await asset(admin.cookie, 'scope=bank&path=TST-2027-0001/q.tex');
        assert.equal(adminTex.status, 200, '管理员可读 q.tex');
        assert.equal((await asset(admin.cookie, 'scope=bank&path=TST-2027-0001/meta.yml')).status, 200, '管理员可读 meta.yml');

        // 学生不存在题目/缺失文件也先被白名单拦下（不泄露存在性）
        assert.equal((await asset(student.cookie, 'scope=bank&path=NOPE-0000/q.tex')).status, 403);
        assert.equal((await asset(student.cookie, 'scope=bank&path=NOPE-0000/fig/q1.png')).status, 404, '白名单内缺失图走 404');

        // D2：TikZ 渲染对师生放行（不再 403；非法请求由路由本身返回 400/404）
        for (const [name, session] of [['student', student], ['teacher', teacher], ['admin', admin]]) {
            const render = await server.request('POST', '/physics-bank-v2/tikz/render', {
                cookie: session.cookie, csrf: session.csrf, headers: { origin: 'http://127.0.0.1' }, body: { code: '' }
            });
            assert.equal(render.status, 400, `${name} tikz render 应进入路由（400 缺少 code），实际 ${render.status}`);
            const img = await server.request('GET', '/physics-bank-v2/tikz/0123456789abcdef0123', { cookie: session.cookie });
            assert.equal(img.status, 404, `${name} 不存在的 tikz 图应为 404，实际 ${img.status}`);
        }
        // 未登录仍 401
        const anon = await server.request('POST', '/physics-bank-v2/tikz/render', { headers: { origin: 'http://127.0.0.1' }, body: { code: '' } });
        assert.equal(anon.status, 401, '未登录 tikz 仍 401');
    } finally {
        await server.close();
    }
});
