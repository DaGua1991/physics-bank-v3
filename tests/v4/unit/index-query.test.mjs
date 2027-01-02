import test from 'node:test';
import assert from 'node:assert/strict';

import { makeBank, readyStore, v3, waitFor, freshV3List } from '../helpers/bank-fixture.mjs';

function pick(result) {
    return JSON.parse(JSON.stringify(result));
}

test('v3 listItems 与 store.listItems 在 16 组筛选/分页下逐字段一致', async () => {
    const bank = makeBank();
    const store = await readyStore(bank);
    try {
        const combos = [
            {},
            { types: '计算题' },
            { types: '计算题,选择题' },
            { tracks: '竞赛' },
            { stages: '一轮', types: '选择题' },
            { tags: '力学' },
            { tags: '力学,基础' },
            { knowledge: 'gaokao:G1.1' },
            { knowledge: 'G1.1' },
            { knowledgeGroups: 'G1' },
            { catalog: 'C01' },
            { catalog: 'C03' },
            { catalog: '__unmapped__' },
            { difficulties: '3,5' },
            { reviews: '待核对,待订正' },
            { answerSources: '__none__' },
            { sources: '汇编一' },
            { q: '电磁' },
            { q: '电磁感应' },
            { q: '牛顿' },
            { q: '难度3' },
            { q: '力学' },
            { q: '6' },
            { q: '不存在的词' },
            { page: '1', pageSize: '3' },
            { page: '2', pageSize: '3', types: '计算题' },
            { page: '1', pageSize: '5', q: '力' },
            { page: '99', pageSize: '2' }
        ];
        for (const filters of combos) {
            const expect = pick(freshV3List(bank, filters));
            const actual = pick(store.listItems(bank.dirs, filters));
            assert.deepEqual(actual, expect, `筛选不一致：${JSON.stringify(filters)}`);
        }
        store.stop();
    } finally {
        store.stop();
    }
});

test('新增、改元数据、软删后的增量结果与 v3 全量结果一致', async () => {
    const bank = makeBank();
    const store = await readyStore(bank);
    try {
        const { writeQuestion } = await import('../helpers/bank-fixture.mjs');
        // 新增一题（直接写盘 + 通知增量，等价 v3 commit 完成回调）
        writeQuestion(bank.root, { id: 'TST-2027-0011', type: '选择题', track: '竞赛', stage: '预赛', difficulty: 4, tags: ['热学'], knowledge: [{ library: 'competition', id: 'C20.1', name: '热力学', path: ['热学'] }], source: '新题源', answer: 'A', review: '已复核', fingerprint: 'fp-0011', stem: '关于热力学第二定律', created: '2027-01-20T00:00:00.000Z' });
        assert.equal(store.applyDelta(bank.dirs, { upsert: ['TST-2027-0011'] }).upserted, 1);
        assert.equal(store.size, 11);

        // 改元数据：把 0004 的 type 改成 计算题（模拟题卡保存 → updateItems 的增量回调）
        const { writeQuestion: rewrite } = await import('../helpers/bank-fixture.mjs');
        rewrite(bank.root, { id: 'TST-2027-0004', type: '计算题', track: '高考', stage: '二轮', difficulty: 2, tags: ['力学'], knowledge: [], source: '模拟卷', answer: '', review: '已复核', fingerprint: 'fp-0004', stem: '用打点计时器测加速度', created: '2027-01-08T00:00:00.000Z' });
        store.applyDelta(bank.dirs, { upsert: ['TST-2027-0004'] });

        // 删一题（软删 → 移出 bank）
        const fs = await import('node:fs');
        const path = await import('node:path');
        fs.rmSync(path.join(bank.root, 'bank', 'TST-2027-0002'), { recursive: true, force: true });
        store.applyDelta(bank.dirs, { remove: ['TST-2027-0002'] });
        assert.equal(store.size, 10);

        for (const filters of [{}, { types: '计算题' }, { types: '选择题' }, { tags: '力学' }, { q: '热力学' }, { q: '打点' }]) {
            const expect = pick(freshV3List(bank, filters));
            const actual = pick(store.listItems(bank.dirs, filters));
            assert.deepEqual(actual, expect, `增量后不一致：${JSON.stringify(filters)}`);
        }
        store.stop();
    } finally {
        store.stop();
    }
});

test('快照落盘后重启可直接从快照装载（ready 同步为 true）且结果一致', async () => {
    const bank = makeBank();
    let store = await readyStore(bank, { autoGrams: false });
    store._writeSnapshotNow(); // 跳过 5s 节流，直接落盘
    const fs = await import('node:fs');
    assert.ok(fs.existsSync(bank.dirs.indexJson), '应写出 index.json');
    assert.ok(fs.existsSync(bank.dirs.indexCsv), '应写出 index.csv');
    assert.ok(fs.existsSync(`${bank.stateDir}/index-state.json`), '应写出 index-state.json');
    store.stop();

    const { IndexStore } = await import('../../../runtime/v4/index/store.mjs');
    const reopened = new IndexStore({ dirs: bank.dirs, stateDir: bank.stateDir, autoTimers: false, autoGrams: false });
    assert.equal(reopened.start(), true, '快照有效时应同步就绪');
    assert.equal(reopened.size, 10);
    assert.deepEqual(pick(reopened.listItems(bank.dirs, { q: '电磁' })), pick(freshV3List(bank, { q: '电磁' })));
    reopened.stop();
});

test('快照损坏 / state 不符 → 拒绝装载并转后台全量重建', async () => {
    const bank = makeBank();
    let store = await readyStore(bank, { autoGrams: false });
    store._writeSnapshotNow();
    store.stop();

    // 篡改 index-state.json 的 checksum → 校验失败
    const fs = await import('node:fs');
    const stateFile = `${bank.stateDir}/index-state.json`;
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    state.checksum = 'deadbeef';
    fs.writeFileSync(stateFile, JSON.stringify(state));

    const { IndexStore } = await import('../../../runtime/v4/index/store.mjs');
    const reopened = new IndexStore({ dirs: bank.dirs, stateDir: bank.stateDir, autoTimers: false, autoGrams: false });
    const immediatelyReady = reopened.start();
    assert.equal(immediatelyReady, false, '校验不过应转后台重建');
    assert.equal(await waitFor(() => reopened.ready && reopened.size === 10, 20000), true, '后台重建应完成');
    assert.deepEqual(pick(reopened.listItems(bank.dirs, { types: '计算题' })), pick(freshV3List(bank, { types: '计算题' })));
    reopened.stop();
});

test('reconcile：外部直接改 bank（绕开增量）也能修正；新增与删除都认', async () => {
    const bank = makeBank();
    const store = await readyStore(bank, { autoGrams: false });
    try {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { writeQuestion } = await import('../helpers/bank-fixture.mjs');

        // 外部改 0001 的 type（直接写盘，不调 applyDelta）
        const dir = path.join(bank.root, 'bank', 'TST-2027-0001');
        const meta = fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8').replace('type: 选择题', 'type: 实验题');
        fs.writeFileSync(path.join(dir, 'meta.yml'), meta);
        // 外部新增 0012
        writeQuestion(bank.root, { id: 'TST-2027-0012', type: '选择题', track: '高考', stage: '一轮', difficulty: 1, tags: ['光学'], knowledge: [], source: '外部新增', answer: 'C', review: '已复核', fingerprint: 'fp-0012', stem: '外部新增题目：平面镜成像', created: '2027-01-21T00:00:00.000Z' });
        // 外部删 0003
        fs.rmSync(path.join(bank.root, 'bank', 'TST-2027-0003'), { recursive: true, force: true });

        const result = await store.reconcile();
        assert.equal(result.added, 1, '新增 1（0012）');
        assert.equal(result.updated, 1, '修改 1（0001）');
        assert.equal(result.removed, 1, '删除 1（0003）');
        assert.equal(store.idToIdx.has('TST-2027-0012'), true);
        assert.equal(store.idToIdx.has('TST-2027-0003'), false, '已删的 0003 应被移除');
        const after = pick(store.listItems(bank.dirs, { types: '实验题' }));
        assert.ok(after.items.some((item) => item.id === 'TST-2027-0001'), '0001 改类型后应能被 实验题 筛出');
        assert.deepEqual(pick(store.listItems(bank.dirs, { q: '外部新增' })), pick(freshV3List(bank, { q: '外部新增' })));
        store.stop();
    } finally {
        store.stop();
    }
});

test('全量重建接口：reindex full 后热替换且结果与 v3 一致', async () => {
    const bank = makeBank();
    const store = await readyStore(bank, { autoGrams: false });
    try {
        const fs = await import('node:fs');
        const path = await import('node:path');
        fs.rmSync(path.join(bank.root, 'bank', 'TST-2027-0006'), { recursive: true, force: true });
        const res = await store.reindex('full');
        assert.equal(res.mode, 'full');
        assert.equal(res.count, 9);
        assert.deepEqual(pick(store.listItems(bank.dirs, {})), pick(freshV3List(bank, {})));
        store.stop();
    } finally {
        store.stop();
    }
});

test('store 未就绪时 supports 为 false（v3 自动回退）', async () => {
    const bank = makeBank();
    const { IndexStore } = await import('../../../runtime/v4/index/store.mjs');
    const store = new IndexStore({ dirs: bank.dirs, stateDir: bank.stateDir, autoTimers: false, autoGrams: false });
    assert.equal(store.supports(bank.dirs), false);
    store.start();
    assert.equal(await waitFor(() => store.ready, 20000), true);
    assert.equal(store.supports(bank.dirs), true);
    assert.equal(store.supports({ bank: '/tmp/other-bank' }), false);
    store.stop();
});
