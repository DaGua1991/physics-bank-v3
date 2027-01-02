import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const pathsV3 = require(path.join(ROOT, 'runtime/v1/lib/host/paths.cjs'));
const indexerV3 = require(path.join(ROOT, 'runtime/v1/lib/host/indexer.cjs'));

test('T6：v3 读取带 publish 字段的 papers.json 正常；v3 写回后 publish 保留', async () => {
    const server = await startTestServer({ withV4: false });
    try {
        const papersDir = path.join(server.dataRoot, '工具箱', '试卷');
        fs.mkdirSync(papersDir, { recursive: true });
        const store = {
            version: 1,
            paperTree: {
                nodes: [
                    {
                        id: 'P1',
                        type: 'paper',
                        name: '相容性测试卷',
                        parent: null,
                        ids: ['TST-2027-0001'],
                        publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', version: 2, publishedBy: 'U-00002' }
                    }
                ]
            },
            sourceGroups: {}
        };
        fs.writeFileSync(path.join(papersDir, 'papers.json'), JSON.stringify(store, null, 2));

        // v3 读：含 publish 字段的树能正常返回
        const list = await server.request('GET', '/physics-bank-v2/papers');
        assert.equal(list.status, 200, list.text.slice(0, 200));
        assert.ok(list.text.includes('相容性测试卷'), 'v3 读到卷名');

        // v3 写：新建文件夹（v3 自己的写入路径）→ publish 字段仍在
        const created = await server.request('POST', '/physics-bank-v2/papers/nodes', { body: { type: 'folder', name: 'v3 新建文件夹', parent: null } });
        assert.ok(created.status === 200 || created.status === 201, created.text.slice(0, 200));

        const after = JSON.parse(fs.readFileSync(path.join(papersDir, 'papers.json'), 'utf8'));
        const p1 = after.paperTree.nodes.find((node) => node.id === 'P1');
        assert.ok(p1, 'P1 节点仍在');
        assert.ok(p1.publish && p1.publish.status === 'published', 'v3 写回后 publish 字段保留');
        assert.equal(p1.publish.answerOverride, 'inherit');
        assert.ok(after.paperTree.nodes.some((node) => node.name === 'v3 新建文件夹'), 'v3 新建的文件夹已写入');
    } finally {
        await server.close();
    }
});

test('T6：v4 写出的 index.json（含 excerptPublic）可被 v3 的索引读取器直接读取', async () => {
    const server = await startTestServer();
    try {
        const { admin } = await seedUsers(server);

        const reindex = await server.request('POST', '/physics-bank-v4/admin/reindex', {
            cookie: admin.cookie,
            csrf: admin.csrf,
            body: { mode: 'full' }
        });
        assert.equal(reindex.status, 200, reindex.text.slice(0, 200));

        const dirs = pathsV3.layout(server.dataRoot);
        const raw = JSON.parse(fs.readFileSync(dirs.indexJson, 'utf8'));
        assert.ok(Array.isArray(raw.items) && raw.items.length > 0, 'v4 索引已落盘');
        assert.ok('excerptPublic' in raw.items[0], 'v4 索引条目包含 excerptPublic');

        // v3 索引读取器（共享同一 indexer.cjs，含相同 shape 期望）能直接读、不抛错
        const direct = indexerV3.readIndex(dirs);
        assert.ok(direct, 'v3 readIndex 直接兼容 v4 索引');
        assert.equal(direct.items.length, raw.items.length);
        const ensured = indexerV3.ensureIndex(dirs);
        assert.equal(ensured.items.length, raw.items.length);
    } finally {
        await server.close();
    }
});

test('T6/M6 上线首启回归：无 PHYSICS_BANK_ROOT 启法下向导不误判；403 带顶层 message', async () => {
    // 复现生产 service.sh 的 v4 启法：只给 PB_V4+PB_CONFIG，不显式设 PHYSICS_BANK_ROOT。
    // 修复前：config-store 在模块加载时快照到的 env 为空 → needsSetup=true（首启向导卡死）；
    //         且 403 响应无顶层 message → 旧前端显示 [object Object]。
    const server = await startTestServer({ withoutBankRootEnv: true });
    try {
        const { admin } = await seedUsers(server);

        const status = await server.request('GET', '/physics-bank-v2/settings/setup-status', { cookie: admin.cookie });
        assert.equal(status.status, 200, status.text.slice(0, 200));
        assert.equal(status.json.needsSetup, false, 'v4 配置了 dataRoot，不应再要求首启向导');
        assert.equal(status.json.configured, true);
        assert.equal(status.json.bankRoot, server.dataRoot);

        const blocked = await server.request('POST', '/physics-bank-v2/settings/bank-root', {
            cookie: admin.cookie,
            csrf: admin.csrf,
            body: { bankRoot: server.dataRoot }
        });
        assert.equal(blocked.status, 403, blocked.text.slice(0, 200));
        assert.equal(blocked.json.error.code, 'DISABLED_IN_V4');
        assert.equal(typeof blocked.json.message, 'string', '顶层 message 供旧前端直接展示');
        assert.ok(blocked.json.message.length > 0);
        assert.equal(blocked.json.error.message, blocked.json.message);
    } finally {
        await server.close();
    }
});
