import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { IndexStore } from '../../../runtime/v4/index/store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BANK_DATA = process.env.PB4_PARITY_BANK || path.join(ROOT, '..', 'pb-v4-sandbox', 'data');

const available = fs.existsSync(path.join(BANK_DATA, 'index.json')) && fs.existsSync(path.join(BANK_DATA, 'bank'));
const skip = available ? false : `跳过：未找到真实题库副本（${BANK_DATA}）`;

test('真实题库副本上：store 与 v3 原 listItems 在 30 组筛选/搜索/分页下逐字节一致', { skip, timeout: 180000 }, async () => {
    const require = (await import('node:module')).createRequire(import.meta.url);
    const paths = require(path.join(ROOT, 'runtime/v1/lib/host/paths.cjs'));
    const build = require(path.join(ROOT, 'runtime/v1/lib/host/build.cjs'));
    const indexer = require(path.join(ROOT, 'runtime/v1/lib/host/indexer.cjs'));

    const dirs = paths.layout(BANK_DATA);
    // CR-17 给索引条目加了 excerptPublic → shape 变化：旧快照被判失效，自动重建一次作为基线
    let index = indexer.readIndex(dirs);
    if (!index) index = indexer.rebuildIndex(dirs);
    assert.ok(index, '需要可读的 index.json 作基线');
    const first = index.items[0];

    const store = new IndexStore({ dirs, stateDir: path.join(BANK_DATA, '.v4-parity-tmp'), autoTimers: false, autoGrams: false });
    const ready = store.start();
    if (!ready && !store.ready) {
        const deadline = Date.now() + 120000;
        while (!store.ready && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(store.ready, true, '快照装载或自动重建后就绪');
    try {
        assert.equal(store.size, index.items.length, '数量一致');

        const sampleTypes = [...new Set(index.items.map((item) => item.type).filter(Boolean))].slice(0, 2);
        const sampleTracks = [...new Set(index.items.map((item) => item.track).filter(Boolean))].slice(0, 2);
        const sampleStages = [...new Set(index.items.map((item) => item.stage).filter(Boolean))].slice(0, 2);
        const sampleSources = [...new Set(index.items.map((item) => item.source).filter(Boolean))].slice(0, 2);
        const kp = first.knowledge?.[0];
        const knowledgeKey = kp ? (kp.library ? `${kp.library}:${kp.id}` : kp.id) : '';
        const groupKey = kp ? String(kp.id).split('.')[0] : '';
        const excerptWord = (first.excerpt || '').slice(0, 2);

        const combos = [
            { page: '1', pageSize: '50' },
            { types: sampleTypes[0] ?? '', page: '1', pageSize: '50' },
            { types: sampleTypes.join(','), page: '2', pageSize: '30' },
            { tracks: sampleTracks[0] ?? '', page: '1', pageSize: '50' },
            { stages: sampleStages[0] ?? '', stages2: undefined, page: '1', pageSize: '50' },
            { sources: sampleSources[0] ?? '', page: '1', pageSize: '20' },
            { tracks: sampleTracks[0] ?? '', stages: sampleStages[0] ?? '', page: '1', pageSize: '40' },
            { reviews: '已复核', page: '1', pageSize: '30' },
            { difficulties: '2,3', page: '1', pageSize: '30' },
            { tags: (first.tags ?? [])[0] ?? '力学', page: '1', pageSize: '30' },
            { knowledge: knowledgeKey, page: '1', pageSize: '30' },
            { knowledgeGroups: groupKey, page: '1', pageSize: '30' },
            { ids: index.items.slice(0, 5).map((item) => item.id).join(','), page: '1', pageSize: '10' },
            { q: excerptWord, page: '1', pageSize: '30' },
            { q: (first.excerpt || '').slice(0, 4), page: '1', pageSize: '30' },
            { q: '电磁', page: '1', pageSize: '30' },
            { q: '电磁感应', page: '1', pageSize: '30' },
            { q: '力学', page: '1', pageSize: '30' },
            { q: '难度3', page: '1', pageSize: '30' },
            { q: 'zzz-不存在', page: '1', pageSize: '30' },
            { types: sampleTypes[0] ?? '', q: '力', page: '1', pageSize: '30' },
            { tracks: sampleTracks[0] ?? '', q: '运动', page: '1', pageSize: '30' },
            { page: '2', pageSize: '50' },
            { page: '999', pageSize: '50' },
            { pageSize: '1' },
            { page: '1', pageSize: '50', reviews: '已复核', tracks: sampleTracks[0] ?? '' },
            { boards: '高中物理', page: '1', pageSize: '50' },
            { kinds: '理论', page: '1', pageSize: '30' },
            { answerSources: '__none__', page: '1', pageSize: '30' },
            { catalog: index.items.find((item) => (item.catalog ?? []).length > 0)?.catalog?.[0]?.id ?? 'C01', page: '1', pageSize: '30' }
        ];

        let checked = 0;
        for (const filters of combos) {
            // 过滤掉空值参数（避免把空字符串当筛选值传进去与 v3 行为不同）
            const clean = {};
            for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') clean[key] = value;
            const expect = JSON.parse(JSON.stringify(build.listItems(dirs, clean)));
            const actual = JSON.parse(JSON.stringify(store.listItems(dirs, clean)));
            assert.deepEqual(actual, expect, `不一致：${JSON.stringify(clean)}`);
            checked += 1;
        }
        assert.equal(checked, combos.length);
    } finally {
        store.stop();
        try { fs.rmSync(path.join(BANK_DATA, '.v4-parity-tmp'), { recursive: true, force: true }); } catch { /* ignore */ }
    }
});
