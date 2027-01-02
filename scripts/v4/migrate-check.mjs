#!/usr/bin/env node
/**
 * 迁移预检（M6 · T7）：对 DataRoot 做只读体检，不创建/不修改任何文件。
 * 用法：node scripts/v4/migrate-check.mjs --data <DataRoot> [--json]
 * 退出码：0 通过（可带 warnings）；2 存在阻断项（problems）。
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (name, dflt = '') => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const dataDir = path.resolve(argOf('data', process.env.PB_DATA_ROOT || ''));
const asJson = args.includes('--json');

const problems = [];
const warnings = [];
const counts = {
    questions: 0,
    indexItems: null,
    papers: 0,
    folders: 0,
    paperRefs: 0,
    missingPaperRefs: 0,
    missingMeta: 0,
    orphanFigs: 0
};

function readBankDirs() {
    const bankDir = path.join(dataDir, 'bank');
    if (!fs.existsSync(bankDir)) {
        problems.push(`缺少 bank 目录：${bankDir}`);
        return { bankDir, dirs: [] };
    }
    let entries = [];
    try {
        entries = fs.readdirSync(bankDir, { withFileTypes: true });
    } catch (error) {
        problems.push(`无法读取 bank 目录：${String(error?.message ?? error)}`);
    }
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
    return { bankDir, dirs };
}

function checkIndex() {
    const file = path.join(dataDir, 'index.json');
    if (!fs.existsSync(file)) {
        warnings.push('index.json 不存在（v4 首次启动会重建索引）');
        return;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        counts.indexItems = Array.isArray(parsed.items) ? parsed.items.length : null;
        if (counts.indexItems === null) warnings.push('index.json 缺少 items 数组');
    } catch (error) {
        warnings.push(`index.json 解析失败（v4 首次启动会重建）：${String(error?.message ?? error)}`);
    }
}

function checkPapers(bankSet) {
    const file = path.join(dataDir, '工具箱', '试卷', 'papers.json');
    if (!fs.existsSync(file)) {
        warnings.push('papers.json 不存在（尚无精品卷）');
        return;
    }
    let doc;
    try {
        doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        problems.push(`papers.json 无法解析：${String(error?.message ?? error)}`);
        return;
    }
    const nodes = doc?.paperTree?.nodes;
    if (!Array.isArray(nodes)) {
        problems.push('papers.json 结构异常：缺少 paperTree.nodes 数组');
        return;
    }
    const missing = [];
    for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (node.type === 'folder') counts.folders += 1;
        else if (node.type === 'paper') counts.papers += 1;
        const ids = Array.isArray(node.ids) ? node.ids : [];
        for (const id of ids) {
            if (typeof id !== 'string' || id === '') continue;
            counts.paperRefs += 1;
            if (!bankSet.has(id)) missing.push(`${node.name || node.id} → ${id}`);
        }
    }
    counts.missingPaperRefs = missing.length;
    if (missing.length > 0) {
        warnings.push(`papers.json 引用了 ${missing.length} 个不存在的题号（样例：${missing.slice(0, 5).join('；')}）`);
    }
}

function checkMetaAndFigs(bankDir, dirs) {
    let missingMeta = 0;
    let orphanFigs = 0;
    for (const name of dirs) {
        const dir = path.join(bankDir, name);
        const metaFile = path.join(dir, 'meta.yml');
        if (!fs.existsSync(metaFile)) {
            missingMeta += 1;
            continue;
        }
        const texFile = path.join(dir, 'q.tex');
        let tex = '';
        try { tex = fs.readFileSync(texFile, 'utf8'); } catch { tex = ''; }
        const figDir = path.join(dir, 'fig');
        if (!fs.existsSync(figDir)) continue;
        let files = [];
        try {
            files = fs.readdirSync(figDir).filter((f) => !f.startsWith('.'));
        } catch { files = []; }
        for (const f of files) {
            // 题图文件通常在 q.tex 中以文件名（不含扩展名或含）被引用；两者都没出现视为孤儿
            const stem = f.replace(/\.[^.]+$/, '');
            if (tex && !tex.includes(f) && !tex.includes(stem)) orphanFigs += 1;
        }
    }
    counts.missingMeta = missingMeta;
    counts.orphanFigs = orphanFigs;
    if (missingMeta > 0) warnings.push(`${missingMeta} 个题目目录缺少 meta.yml`);
    if (orphanFigs > 0) warnings.push(`${orphanFigs} 个题图文件未被 q.tex 引用（孤儿图片，仅统计不阻断）`);
}

function main() {
    if (!dataDir || !fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
        problems.push(`DataRoot 不存在或不是目录：${dataDir || '（未指定 --data）'}`);
    } else {
        const { bankDir, dirs } = readBankDirs();
        counts.questions = dirs.length;
        if (dirs.length === 0) warnings.push('bank/ 下没有题目目录');
        const bankSet = new Set(dirs);
        checkIndex();
        checkPapers(bankSet);
        checkMetaAndFigs(bankDir, dirs);
        counts.hasDotV4 = fs.existsSync(path.join(dataDir, '.v4'));
    }
    const result = {
        ok: problems.length === 0,
        dataDir,
        counts,
        problems,
        warnings
    };
    if (asJson) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(`迁移预检 ${result.ok ? '通过' : '未通过'}：${dataDir}`);
        console.log(`  题目 ${counts.questions}（索引 ${counts.indexItems === null ? '—' : counts.indexItems}）；精品卷 ${counts.papers} 卷 / ${counts.folders} 文件夹；引用 ${counts.paperRefs}（缺失 ${counts.missingPaperRefs}）`);
        console.log(`  meta 缺失 ${counts.missingMeta}；孤儿图片 ${counts.orphanFigs}；.v4 ${counts.hasDotV4 ? '已存在' : '无'}`);
        for (const p of problems) console.log(`  [阻断] ${p}`);
        for (const w of warnings) console.log(`  [提示] ${w}`);
    }
    process.exit(result.ok ? 0 : 2);
}

main();
