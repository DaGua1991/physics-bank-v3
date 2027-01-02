/**
 * 投稿素材校验（M3）：允许 PDF / PNG / JPG / JPEG / WEBP；扩展名 + 魔数双校验；
 * 单文件 ≤ 20MB、合计 ≤ 60MB、一次 1–10 个；请求体上限 96MB（base64 放大后的余量）。
 */
import crypto from 'node:crypto';

export class SubmissionError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export const LIMITS = {
    maxFiles: 10,
    maxFileBytes: 20 * 1024 * 1024,
    maxTotalBytes: 60 * 1024 * 1024,
    maxBodyBytes: 96 * 1024 * 1024,
    maxNoteLength: 500
};

const TYPES = {
    pdf: { mime: 'application/pdf', magic: (buf) => buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-' },
    png: {
        mime: 'image/png',
        magic: (buf) => buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
            && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
    },
    jpg: { mime: 'image/jpeg', magic: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff },
    jpeg: { mime: 'image/jpeg', magic: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff },
    webp: {
        mime: 'image/webp',
        magic: (buf) => buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP'
    }
};

export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

/** 原始文件名只用于展示：去掉路径分隔符/控制字符，限长 120；空则给兜底名。 */
export function sanitizeName(name, fallback = 'file') {
    let text = String(name ?? '');
    text = text.replace(/[\u0000-\u001f\u007f]/g, '');
    text = text.replace(/^.*[\\/]/, '');
    text = text.trim();
    if (text === '' || text === '.' || text === '..') return fallback;
    if (text.length > 120) {
        const ext = /\.[A-Za-z0-9]{1,6}$/.exec(text)?.[0] ?? '';
        text = text.slice(0, 120 - ext.length) + ext;
    }
    return text;
}

export function sanitizeNote(note) {
    const text = String(note ?? '').trim();
    if (text.length > LIMITS.maxNoteLength) {
        throw new SubmissionError(400, 'VALIDATION_FAILED', `说明最多 ${LIMITS.maxNoteLength} 字`, { field: 'note' });
    }
    return text;
}

function decodeBase64(data) {
    let text = String(data ?? '');
    if (text.startsWith('data:')) {
        const comma = text.indexOf(',');
        if (comma < 0) throw new SubmissionError(400, 'VALIDATION_FAILED', '文件内容不是合法的 dataURL', { field: 'files' });
        text = text.slice(comma + 1);
    }
    text = text.replace(/\s+/g, '');
    if (text === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 === 1) {
        throw new SubmissionError(400, 'VALIDATION_FAILED', '文件内容不是合法的 base64', { field: 'files' });
    }
    return text;
}

/**
 * 校验并解码一组上传文件。
 * @param {Array<{name?: string, data?: string}>} files
 * @returns {Array<{name: string, ext: string, mime: string, buffer: Buffer, sha256: string}>}
 */
export function decodeUploads(files) {
    if (!Array.isArray(files) || files.length === 0) {
        throw new SubmissionError(400, 'VALIDATION_FAILED', '至少上传 1 个文件（PDF 或题目截图）', { field: 'files' });
    }
    if (files.length > LIMITS.maxFiles) {
        throw new SubmissionError(400, 'VALIDATION_FAILED', `一次最多上传 ${LIMITS.maxFiles} 个文件`, { field: 'files' });
    }
    const out = [];
    let totalBytes = 0;
    for (let i = 0; i < files.length; i += 1) {
        const entry = files[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new SubmissionError(400, 'VALIDATION_FAILED', `第 ${i + 1} 个文件格式不对`, { field: 'files' });
        }
        const name = sanitizeName(entry.name, `file-${i + 1}`);
        const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? '').toLowerCase();
        if (!ext || !Object.prototype.hasOwnProperty.call(TYPES, ext)) {
            throw new SubmissionError(400, 'VALIDATION_FAILED', `第 ${i + 1} 个文件类型不支持（仅限 ${ALLOWED_EXTENSIONS.join(' / ')}）`, { field: 'files' });
        }
        const clean = decodeBase64(entry.data);
        const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
        const size = Math.floor((clean.length * 3) / 4) - padding;
        if (size <= 0) {
            throw new SubmissionError(400, 'VALIDATION_FAILED', `第 ${i + 1} 个文件是空的`, { field: 'files' });
        }
        if (size > LIMITS.maxFileBytes) {
            throw new SubmissionError(413, 'PAYLOAD_TOO_LARGE', `第 ${i + 1} 个文件超过 ${Math.round(LIMITS.maxFileBytes / 1024 / 1024)}MB`, { field: 'files' });
        }
        totalBytes += size;
        if (totalBytes > LIMITS.maxTotalBytes) {
            throw new SubmissionError(413, 'PAYLOAD_TOO_LARGE', `全部文件合计超过 ${Math.round(LIMITS.maxTotalBytes / 1024 / 1024)}MB`, { field: 'files' });
        }
        const buffer = Buffer.from(clean, 'base64');
        const type = TYPES[ext];
        if (!type.magic(buffer)) {
            throw new SubmissionError(400, 'VALIDATION_FAILED', `第 ${i + 1} 个文件内容与扩展名不符（不是合法的 ${ext.toUpperCase()}）`, { field: 'files' });
        }
        out.push({
            name,
            ext,
            mime: type.mime,
            buffer,
            sha256: crypto.createHash('sha256').update(buffer).digest('hex')
        });
    }
    return out;
}

export function mimeOf(ext) {
    return TYPES[ext]?.mime ?? 'application/octet-stream';
}
