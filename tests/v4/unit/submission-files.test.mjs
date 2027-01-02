import test from 'node:test';
import assert from 'node:assert/strict';

import { LIMITS, SubmissionError, decodeUploads, sanitizeName, sanitizeNote } from '../../../runtime/v4/submissions/files.mjs';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fakepngdata', 'latin1')]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBP', 'latin1'), Buffer.from('VP8 ', 'latin1')]);

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

test('投稿素材校验：合法类型通过、魔数/类型/大小/数量/非法 base64 被拒', () => {
    const ok = decodeUploads([
        { name: '试卷.pdf', data: dataUrl('application/pdf', PDF) },
        { name: '截图.PNG', data: PNG.toString('base64') },
        { name: 'a.jpg', data: JPG.toString('base64') },
        { name: 'b.webp', data: WEBP.toString('base64') }
    ]);
    assert.equal(ok.length, 4);
    assert.equal(ok[0].ext, 'pdf');
    assert.equal(ok[0].mime, 'application/pdf');
    assert.equal(ok[1].ext, 'png');
    assert.equal(ok[1].mime, 'image/png');
    assert.equal(ok[2].mime, 'image/jpeg');
    assert.equal(ok[3].mime, 'image/webp');
    assert.equal(ok[0].sha256.length, 64);
    assert.equal(ok[0].name, '试卷.pdf');

    const expectErr = (fn, code, status) => assert.throws(fn, (error) => {
        assert.ok(error instanceof SubmissionError);
        assert.equal(error.code, code);
        if (status) assert.equal(error.status, status);
        return true;
    });

    expectErr(() => decodeUploads([]), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads(null), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads(Array.from({ length: 11 }, () => ({ name: 'a.pdf', data: PDF.toString('base64') }))), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads([{ name: 'a.txt', data: 'aGVsbG8=' }]), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads([{ name: 'a.pdf', data: PNG.toString('base64') }]), 'VALIDATION_FAILED', 400); // 扩展名与魔数不符
    expectErr(() => decodeUploads([{ name: 'a.pdf', data: 'not-base64***' }]), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads([{ name: 'a.pdf', data: 'data:application/pdf;base64,' }]), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads([{ name: 'a.pdf', data: 'data:application/pdf' }]), 'VALIDATION_FAILED', 400);
    expectErr(() => decodeUploads(['x']), 'VALIDATION_FAILED', 400);

    // 大小上限（临时改小 LIMITS，测完恢复）
    const originalFile = LIMITS.maxFileBytes;
    const originalTotal = LIMITS.maxTotalBytes;
    try {
        LIMITS.maxFileBytes = 16;
        expectErr(() => decodeUploads([{ name: 'a.pdf', data: PDF.toString('base64') }]), 'PAYLOAD_TOO_LARGE', 413);
        LIMITS.maxFileBytes = originalFile;
        LIMITS.maxTotalBytes = PDF.length + 4;
        expectErr(() => decodeUploads([
            { name: 'a.pdf', data: PDF.toString('base64') },
            { name: 'b.pdf', data: PDF.toString('base64') }
        ]), 'PAYLOAD_TOO_LARGE', 413);
    } finally {
        LIMITS.maxFileBytes = originalFile;
        LIMITS.maxTotalBytes = originalTotal;
    }
});

test('文件名与说明清洗', () => {
    assert.equal(sanitizeName('..\\..\\etc/passwd'), 'passwd');
    assert.equal(sanitizeName('C:\\tmp\\试卷.pdf'), '试卷.pdf');
    assert.equal(sanitizeName('a\u0000b\u001f.pdf'), 'ab.pdf');
    assert.equal(sanitizeName(''), 'file');
    assert.equal(sanitizeName('..', 'fallback.pdf'), 'fallback.pdf');
    const long = sanitizeName(`${'x'.repeat(200)}.pdf`);
    assert.ok(long.length <= 120);
    assert.ok(long.endsWith('.pdf'));
    assert.equal(sanitizeNote('  备注  '), '备注');
    assert.equal(sanitizeNote(undefined), '');
    assert.throws(() => sanitizeNote('y'.repeat(501)), (error) => error.code === 'VALIDATION_FAILED');
});
