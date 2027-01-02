import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBank, readyStore, v3, waitFor, freshV3List } from '../helpers/bank-fixture.mjs';
import hook from '../../../runtime/v4/index/hook.cjs';
import { createIndexStore } from '../../../runtime/v4/index/store.mjs';

function pick(result) {
    return JSON.parse(JSON.stringify(result));
}

test('hook 装配后：v3 的 indexer / build.listItems / updateItems / deleteItems 走内存索引且不触发全量重建', async () => {
    const bank = makeBank();
    const store = createIndexStore({ dirs: bank.dirs, stateDir: bank.stateDir, autoTimers: false, autoGrams: false, log: () => {} });
    try {
        assert.equal(hook.getStore(), store);
        assert.equal(await waitFor(() => store.ready, 20000), true);
        assert.equal(store.supports(bank.dirs), true);

        // 计数探针
        let applyDeltaCalls = 0;
        let rebuildCalls = 0;
        let listCalls = 0;
        const origApply = store.applyDelta.bind(store);
        store.applyDelta = (...args) => { applyDeltaCalls += 1; return origApply(...args); };
        const origRebuild = store.rebuildFull.bind(store);
        store.rebuildFull = (...args) => { rebuildCalls += 1; return origRebuild(...args); };
        const origList = store.listItems.bind(store);
        store.listItems = (...args) => { listCalls += 1; return origList(...args); };

        // 1) v3 读：ensureIndex / listItems / findByFingerprint 都被 store 接管
        const ensured = v3.indexer.ensureIndex(bank.dirs);
        assert.equal(ensured.items.length, 10);
        assert.equal(ensured.seq >= 10, true);
        const viaV3 = pick(v3.build.listItems(bank.dirs, { types: '计算题', page: '1', pageSize: '3' }));
        assert.equal(listCalls, 1, 'v3 listItems 应委派到 store.listItems');
        const viaStore = pick(store.listItems(bank.dirs, { types: '计算题', page: '1', pageSize: '3' }));
        assert.deepEqual(viaV3, viaStore);
        const found = v3.indexer.findByFingerprint(bank.dirs, 'fp-0001');
        assert.equal(found?.id, 'TST-2027-0001');
        assert.equal(v3.indexer.findByFingerprint(bank.dirs, '不存在'), null);

        // 2) v3 写：updateItems 触发增量 upsert（不重建）
        const updated = v3.build.updateItems(bank.dirs, { ids: ['TST-2027-0004'], patch: { type: '计算题', review: '已复核' } });
        assert.deepEqual(updated.updated, ['TST-2027-0004']);
        assert.equal(applyDeltaCalls, 1, 'updateItems 应走增量');
        assert.equal(rebuildCalls, 0, 'updateItems 不应触发全量重建');
        const afterUpdate = store.listItems(bank.dirs, { types: '计算题' });
        assert.ok(afterUpdate.items.some((item) => item.id === 'TST-2027-0004'), '改类型后应进入 计算题');

        // 3) v3 软删：deleteItems → 增量 remove（不重建）
        const removed = v3.deleteItems.deleteItems(bank.dirs, ['TST-2027-0005']);
        assert.deepEqual(removed.removed, ['TST-2027-0005']);
        assert.equal(applyDeltaCalls, 2, 'deleteItems 应走增量');
        assert.equal(rebuildCalls, 0, 'deleteItems 不应触发全量重建');
        assert.equal(store.listItems(bank.dirs, { q: '带电粒子' }).items.length, 0);

        // 4) 与 v3 原逻辑全量重扫结果对照
        hook.setStore(null);
        for (const filters of [{ types: '计算题' }, { q: '打点' }, { page: '1', pageSize: '4' }]) {
            assert.deepEqual(pick(store.listItems(bank.dirs, filters)), pick(freshV3List(bank, filters)), `委派后不一致：${JSON.stringify(filters)}`);
        }
    } finally {
        hook.setStore(null);
        store.stop();
    }
});
