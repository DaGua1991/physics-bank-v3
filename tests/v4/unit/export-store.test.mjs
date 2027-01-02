/** M4 · 导出作业存储（序号、生命周期、去重、过期清理、重启恢复）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createExportStore, EXPORT_TTL_MS } from '../../../runtime/v4/exports/store.mjs';

function makeStore(startIso = '2027-01-02T08:00:00.000Z') {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-expstore-'));
    const clock = { ts: Date.parse(startIso) };
    const store = createExportStore({ stateDir, now: () => new Date(clock.ts), log: () => {} });
    return { stateDir, store, clock };
}

function sampleJob(id, over = {}) {
    return {
        id, kind: 'my-paper', requesterId: 'U-s1', requesterRole: 'student', paperId: 'P1', paperName: '卷1',
        format: 'pdf', status: 'queued', createdAt: '2027-01-02T08:00:00.000Z', startedAt: null, finishedAt: null,
        expiresAt: null, files: [], primaryFile: null, error: null, ...over
    };
}

test('nextId：同一天递增、跨天重置；非法 id 不读不删', () => {
    const { store, clock } = makeStore();
    assert.equal(store.nextId(), 'EXP-20270102-0001');
    assert.equal(store.nextId(), 'EXP-20270102-0002');
    clock.ts = Date.parse('2027-01-03T00:00:00.000Z');
    assert.equal(store.nextId(), 'EXP-20270103-0001');
    assert.equal(store.read('../../etc/passwd'), null);
    assert.equal(store.dirOf('../x'), null);
    assert.equal(store.remove('../x'), false);
});

test('create/read/update：作业落盘、可更新、.bak 不产生垃圾状态', () => {
    const { store } = makeStore();
    const id = store.nextId();
    store.create(sampleJob(id));
    assert.equal(store.read(id).status, 'queued');
    const updated = store.update(id, { status: 'running', startedAt: '2027-01-02T08:01:00.000Z' });
    assert.equal(updated.status, 'running');
    assert.equal(store.read(id).startedAt, '2027-01-02T08:01:00.000Z');
    assert.equal(store.update('EXP-20990101-0001', { status: 'x' }), null);
});

test('findActive：同人同卷同格式的 queued/running 才命中', () => {
    const { store } = makeStore();
    const id1 = store.nextId();
    store.create(sampleJob(id1));
    assert.equal(store.findActive('U-s1', 'P1', 'pdf').id, id1);
    assert.equal(store.findActive('U-s1', 'P1', 'tex'), null, '格式不同不命中');
    assert.equal(store.findActive('U-s2', 'P1', 'pdf'), null, '别人不命中');
    store.update(id1, { status: 'done' });
    assert.equal(store.findActive('U-s1', 'P1', 'pdf'), null, '已完成不命中');
});

test('recoverInterrupted：queued/running → failed(INTERRUPTED)；done 不动', () => {
    const { store } = makeStore();
    const a = store.nextId();
    const b = store.nextId();
    const c = store.nextId();
    store.create(sampleJob(a, { status: 'queued' }));
    store.create(sampleJob(b, { status: 'running' }));
    store.create(sampleJob(c, { status: 'done', finishedAt: '2027-01-02T08:05:00.000Z', expiresAt: '2027-01-03T08:05:00.000Z' }));
    assert.equal(store.recoverInterrupted(), 2);
    assert.equal(store.read(a).status, 'failed');
    assert.equal(store.read(a).error.code, 'INTERRUPTED');
    assert.equal(store.read(b).status, 'failed');
    assert.equal(store.read(c).status, 'done');
});

test('isExpired / sweep：过期 done/failed 目录被删、未过期保留、无 job 的旧目录也清', () => {
    const { store, stateDir, clock } = makeStore();
    const doneId = store.nextId();
    const freshId = store.nextId();
    store.create(sampleJob(doneId, {
        status: 'done',
        finishedAt: '2027-01-02T08:05:00.000Z',
        expiresAt: new Date(Date.parse('2027-01-02T08:05:00.000Z') + EXPORT_TTL_MS).toISOString()
    }));
    store.create(sampleJob(freshId, {
        status: 'done',
        finishedAt: '2027-01-02T08:30:00.000Z',
        expiresAt: new Date(Date.parse('2027-01-02T08:30:00.000Z') + EXPORT_TTL_MS).toISOString()
    }));
    // 一个没有 job.json 的旧目录
    const orphan = path.join(stateDir, 'exports', 'EXP-20270101-0009');
    fs.mkdirSync(orphan, { recursive: true });
    const old = new Date(clock.ts - EXPORT_TTL_MS - 60000);
    fs.utimesSync(orphan, old, old);

    assert.equal(store.isExpired(store.read(doneId)), false, '未过期');
    clock.ts = Date.parse('2027-01-03T08:10:00.000Z');
    assert.equal(store.isExpired(store.read(doneId)), true, 'doneId 已过期（08:05+24h）');
    assert.equal(store.isExpired(store.read(freshId)), false, 'freshId 未过期（08:30+24h）');

    const result = store.sweep();
    assert.ok(result.removed >= 2, `至少删掉过期作业与孤儿目录（实际 ${result.removed}）`);
    assert.equal(store.read(doneId), null);
    assert.ok(store.read(freshId), '未过期保留');
    assert.equal(fs.existsSync(orphan), false);
});

test('remove：删除整个作业目录（含 work/files）', () => {
    const { store } = makeStore();
    const id = store.nextId();
    store.create(sampleJob(id));
    const dir = store.dirOf(id);
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'work', 'x.txt'), 'x');
    assert.equal(store.remove(id), true);
    assert.equal(fs.existsSync(dir), false);
});
