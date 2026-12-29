'use strict';

/**
 * 高考章节目录（人教版教材目录）。
 *
 * 默认读插件自带 data/catalog-gaokao.json；题库 _catalog/gaokao.json 可覆盖。
 * 目录只做静态数据，不支持任意路径；编辑器写回题库覆盖层。
 */
const fs = require('node:fs');
const path = require('node:path');

const BUNDLED_FILE = path.join(__dirname, 'data', 'catalog-gaokao.json');
const BANK_RELATIVE = path.join('_catalog', 'gaokao.json');
const MAX_NODES = 3000;
const FORBIDDEN = /学生实验|课题研究|索引|致同学们/;

function cleanText(value, limit = 120) { return String(value ?? '').trim().slice(0, limit); }
function normalizeNode(node, depth, used) {
    const out = { id: cleanText(node?.id, 120), name: cleanText(node?.name, 120) };
    if (out.id === '' || out.name === '' || used.has(out.id)) return null;
    used.add(out.id);
    if (node?.page !== undefined && node.page !== null && String(node.page).trim() !== '') out.page = Number(node.page) || null;
    if (depth < 2 && Array.isArray(node?.children)) {
        out.children = node.children.map((child) => normalizeNode(child, depth + 1, used)).filter(Boolean);
    }
    return out;
}

function normalizeCatalog(raw) {
    const used = new Set();
    const books = (Array.isArray(raw?.books) ? raw.books : []).map((book, bi) => {
        const entry = normalizeNode(book, 0, used);
        if (entry === null) return null;
        entry.name = cleanText(book?.name || entry.name);
        const chapters = (Array.isArray(book?.chapters) ? book.chapters : [])
            .map((chapter, ci) => {
                const c = normalizeNode(chapter, 1, used);
                if (c === null) return null;
                c.name = cleanText(chapter?.name || c.name);
                c.sections = (Array.isArray(chapter?.sections) ? chapter.sections : [])
                    .map((section, si) => {
                        const sn = normalizeNode(section, 2, used);
                        if (sn === null) return null;
                        sn.name = cleanText(section?.name || sn.name);
                        return sn;
                    }).filter(Boolean);
                return c.sections.length > 0 ? c : null;
            }).filter(Boolean);
        entry.chapters = chapters;
        return chapters.length > 0 ? entry : null;
    }).filter(Boolean);
    return {
        schema: 'physics-bank-catalog/1',
        track: cleanText(raw?.track, 20) || '高考',
        name: cleanText(raw?.name, 80) || '人教版高中物理目录',
        source: cleanText(raw?.source, 300),
        books: books.slice(0, 20)
    };
}

function loadCatalog(bankRoot, options = {}) {
    const candidates = [];
    if (typeof bankRoot === 'string' && bankRoot !== '') candidates.push(path.join(bankRoot, BANK_RELATIVE));
    candidates.push(BUNDLED_FILE);
    for (const file of candidates) {
        try {
            if (!fs.existsSync(file)) continue;
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            return { ok: true, origin: file === BUNDLED_FILE ? 'plugin' : 'bank', file, ...normalizeCatalog(raw) };
        } catch { /* try next */ }
    }
    return { ok: false, error: '找不到章节目录文件', books: [] };
}

function flattenCatalog(data) {
    const nodes = new Map();
    for (const book of data?.books ?? []) {
        nodes.set(book.id, { id: book.id, name: book.name, path: [book.name], level: 'book' });
        for (const chapter of book.chapters ?? []) {
            const cp = [book.name, chapter.name];
            nodes.set(chapter.id, { id: chapter.id, name: chapter.name, path: cp, level: 'chapter' });
            for (const section of chapter.sections ?? []) {
                const sp = [...cp, section.name];
                nodes.set(section.id, { id: section.id, name: section.name, path: sp, level: 'section', page: section.page ?? null });
            }
        }
    }
    return nodes;
}

function saveCatalog(bankRoot, raw) {
    if (typeof bankRoot !== 'string' || bankRoot === '') throw new Error('缺少题库根');
    const data = normalizeCatalog(raw);
    if (data.books.length === 0) throw new Error('目录不能为空');
    const file = path.join(bankRoot, BANK_RELATIVE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temp, file);
    return { ok: true, file, data };
}

module.exports = { BUNDLED_FILE, BANK_RELATIVE, normalizeCatalog, loadCatalog, flattenCatalog, saveCatalog, FORBIDDEN };
