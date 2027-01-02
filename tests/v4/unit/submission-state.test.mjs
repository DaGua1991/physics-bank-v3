import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSubmissions } from '../../../runtime/v4/submissions/store.mjs';
import { decodeUploads } from '../../../runtime/v4/submissions/files.mjs';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

function setup() {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-sub-'));
    let tick = 0;
    const now = () => new Date(Date.UTC(2027, 0, 2, 1, 0, tick++));
    const submissions = createSubmissions({ dataRoot, now });
    return { dataRoot, submissions };
}

test('投稿存储：落盘、序号命名、状态机与取值', () => {
    const { dataRoot, submissions } = setup();
    try {
        const decoded = decodeUploads([
            { name: '试卷 一.pdf', data: PDF.toString('base64') },
            { name: '截图.png', data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]).toString('base64') }
        ]);
        const record = submissions.create({ submitterId: 'U-00002', submitterRole: 'teacher', note: '两题', decoded });
        assert.equal(record.id, 'SUB-20270102-0001');
        assert.equal(record.status, 'pending');
        assert.equal(record.files.length, 2);
        assert.equal(record.files[0].index, 1);
        assert.equal(record.files[0].name, '试卷 一.pdf');
        assert.equal(record.files[0].file, 'file-01.pdf');
        assert.equal(record.files[1].file, 'file-02.png');

        const dir = path.join(dataRoot, '_submissions', record.id);
        assert.ok(fs.existsSync(path.join(dir, 'files', 'file-01.pdf')));
        assert.ok(fs.existsSync(path.join(dir, 'files', 'file-02.png')));
        const metaMode = fs.statSync(path.join(dir, 'submission.json')).mode & 0o777;
        assert.equal(metaMode, 0o600);
        assert.equal(fs.readFileSync(path.join(dir, 'files', 'file-01.pdf')).length, PDF.length);

        // 同日第二条编号递增
        const second = submissions.create({ submitterId: 'U-00002', submitterRole: 'teacher', note: '', decoded: decodeUploads([{ name: 'b.pdf', data: PDF.toString('base64') }]) });
        assert.equal(second.id, 'SUB-20270102-0002');

        // 取文件
        const { entry, absPath } = submissions.fileOf(record, 2);
        assert.equal(entry.name, '截图.png');
        assert.ok(absPath.endsWith('file-02.png'));
        assert.throws(() => submissions.fileOf(record, 3), (e) => e.status === 404);
        assert.throws(() => submissions.fileOf(record, 'abc'), (e) => e.status === 404);

        // 状态机：pending → processed；终态不可再流转
        const processed = submissions.transition(record.id, ['pending'], { status: 'processed', handledBy: 'U-00001', handledAt: '2027-01-02T02:00:00.000Z', handleNote: '已入库', publishedQuestionId: 'PHY-2027-0001' });
        assert.equal(processed.status, 'processed');
        assert.equal(processed.publishedQuestionId, 'PHY-2027-0001');
        assert.throws(() => submissions.transition(record.id, ['pending'], { status: 'rejected' }), (e) => e.status === 409 && e.code === 'INVALID_STATE');
        assert.throws(() => submissions.transition('SUB-20270102-9999', ['pending'], { status: 'withdrawn' }), (e) => e.status === 404);

        // 非状态补丁（intakeJobId）
        const patched = submissions.patch(second.id, { intakeJobId: 'in-abc' });
        assert.equal(patched.intakeJobId, 'in-abc');
        assert.equal(patched.status, 'pending');

        // 列表过滤
        assert.equal(submissions.list({ submitterId: 'U-00002' }).length, 2);
        assert.equal(submissions.list({ submitterId: 'U-00002', status: 'pending' }).length, 1);
        assert.equal(submissions.list({ submitterId: 'U-00099' }).length, 0);
        assert.equal(submissions.list({ status: 'processed' }).length, 1);

        // 非法 id 读取
        assert.equal(submissions.read('../x'), null);
        assert.equal(submissions.read('SUB-20270102-0009'), null);
    } finally {
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});
