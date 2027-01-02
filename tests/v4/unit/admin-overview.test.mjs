import test from 'node:test';
import assert from 'node:assert/strict';

import { buildOverview } from '../../../runtime/v4/routes/admin-routes.mjs';

function fakeDeps() {
    return {
        store: {
            status: () => ({
                ready: true,
                gramsReady: true,
                count: 42,
                broken: 1,
                builtAt: '2027-01-01T00:00:00.000Z',
                lastReconcileAt: '2027-01-02T00:00:00.000Z',
                lastReconcile: { added: 1, updated: 2, removed: 0, ms: 33 }
            })
        },
        accounts: {
            list: () => [
                { id: 'U-1', role: 'admin', status: 'active' },
                { id: 'U-2', role: 'teacher', status: 'active' },
                { id: 'U-3', role: 'teacher', status: 'disabled' },
                { id: 'U-4', role: 'student', status: 'active' },
                { id: 'U-5', role: 'student', status: 'active' }
            ]
        },
        submissions: {
            list: () => [
                { id: 'S-1', status: 'pending' },
                { id: 'S-2', status: 'pending' },
                { id: 'S-3', status: 'processed' },
                { id: 'S-4', status: 'rejected' }
            ]
        },
        corrections: {
            list: (filters) => {
                assert.deepEqual(filters, { role: 'admin' }, '纠错按管理员全量统计');
                return [
                    { id: 'C-1', status: 'open' },
                    { id: 'C-2', status: 'resolved' },
                    { id: 'C-3', status: 'resolved' }
                ];
            }
        },
        papersAccess: {
            readNodes: () => [
                { id: 'F1', type: 'folder' },
                { id: 'P1', type: 'paper', publish: { status: 'published' } },
                { id: 'P2', type: 'paper', publish: { status: 'draft' } },
                { id: 'P3', type: 'paper' }
            ]
        }
    };
}

test('buildOverview：按来源汇总数字', () => {
    const overview = buildOverview(fakeDeps());
    assert.equal(typeof overview.generatedAt, 'string');

    assert.equal(overview.questions.count, 42);
    assert.equal(overview.questions.broken, 1);
    assert.equal(overview.questions.indexReady, true);
    assert.equal(overview.questions.gramsReady, true);

    assert.equal(overview.users.total, 5);
    assert.equal(overview.users.active, 4);
    assert.equal(overview.users.disabled, 1);
    assert.deepEqual(overview.users.byRole, { admin: 1, teacher: 2, student: 2 });

    assert.equal(overview.submissions.total, 4);
    assert.deepEqual(overview.submissions.byStatus, { pending: 2, processed: 1, rejected: 1, withdrawn: 0 });

    assert.equal(overview.corrections.total, 3);
    assert.deepEqual(overview.corrections.byStatus, { open: 1, resolved: 2, rejected: 0 });

    assert.deepEqual(overview.papers, { folders: 1, papers: 3, published: 1 });

    assert.equal(overview.index.builtAt, '2027-01-01T00:00:00.000Z');
    assert.equal(overview.index.lastReconcileAt, '2027-01-02T00:00:00.000Z');
    assert.equal(overview.index.lastReconcile.ms, 33);
});

test('buildOverview：缺数据源/数据源抛错时走安全默认值', () => {
    const empty = buildOverview({});
    assert.equal(empty.questions.count, null);
    assert.equal(empty.questions.indexReady, false);
    assert.equal(empty.users.total, 0);
    assert.equal(empty.submissions.total, 0);
    assert.equal(empty.corrections.total, 0);
    assert.deepEqual(empty.papers, { folders: 0, papers: 0, published: 0 });

    const throwing = buildOverview({
        store: { status: () => { throw new Error('boom'); } },
        accounts: { list: () => { throw new Error('boom'); } },
        submissions: { list: () => { throw new Error('boom'); } },
        corrections: { list: () => { throw new Error('boom'); } },
        papersAccess: { readNodes: () => { throw new Error('boom'); } }
    });
    assert.equal(throwing.questions.count, null);
    assert.equal(throwing.users.total, 0);
    assert.equal(throwing.submissions.total, 0);
    assert.equal(throwing.corrections.total, 0);
    assert.equal(throwing.papers.papers, 0);
});
