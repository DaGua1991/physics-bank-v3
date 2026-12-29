/**
 * 题库 v2 存储管理：统计、缓存/任务清理、快照备份与恢复。
 *
 * 所有数据都在题库根下；快照默认只包含正式数据，不含缓存和任务。
 * 2026-12-24 加固：题库根动态解析、回收站生命周期、快照校验/保护/回滚、
 * 统计缓存失效、快照与清理互斥、流式下载与哈希。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createZip, extractZip } from './zip-lite.mjs';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonBody, httpError, errorStatus, pipeStream } from './http-body.mjs';
import { invalidateStorageCache, storageCacheVersion } from './storage-cache.mjs';
import { isUnfinishedJob, normalizeJobStatus } from './job-protocol.mjs';

const require = createRequire(import.meta.url);
const v1Paths = require('../../v1/lib/host/paths.cjs');
const v1Indexer = require('../../v1/lib/host/indexer.cjs');

const PREFIX = '/physics-bank-v2/storage';
const GB = 1024 ** 3;
const DAY = 24 * 60 * 60 * 1000;
const SNAPSHOT_SCOPES = new Set(['bank', 'templates', '_drafts', 'inbox', 'index.json', 'index.csv']);

function bankRoot() { return activeBankRoot(); }
function jobRoot() { return path.join(bankRoot(), '工具箱', 'jobs'); }
function backupsDir() { return path.join(bankRoot(), 'backups', 'snapshots'); }
function settingsFilePath() { return path.join(jobRoot(), 'storage.json'); }
function stateFilePath() { return path.join(jobRoot(), 'storage-state.json'); }
function trashRoot() { return path.join(jobRoot(), '.trash'); }

function writeJsonAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 4)}`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(temp, file);
}

function storageLocks() {
    try { return JSON.parse(fs.readFileSync(path.join(bankRoot(), '_storage', 'locks.json'), 'utf8'))?.locks ?? {}; } catch { return {}; }
}
function isLockedPath(target) {
    if (!target) return false;
    const base = bankRoot(); const rel = path.relative(base, target).split(path.sep).join('/');
    if (!rel || rel.startsWith('..')) return false;
    const locks = storageLocks(); const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
        const key = parts.slice(0, i).join('/'); const lock = locks[key];
        if (lock?.locked && (key === rel || lock.recursive !== false)) return true;
    }
    // 子树里任一子项被锁定，也不允许删/清其父目录
    const prefix = `${rel}/`;
    if (Object.keys(locks).some((key) => key.startsWith(prefix) && locks[key]?.locked === true)) return true;
    return false;
}

/** 毫秒时间戳解析：兼容数字（judge-keys/solve-draft 的 Date.now()）与 ISO 字符串。 */
function toMs(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const text = String(value ?? '').trim();
    if (text === '') return NaN;
    if (/^\d+$/.test(text)) return Number(text);
    return Date.parse(text);
}
function retentionDaysFor(status, retention) {
    const normalized = normalizeJobStatus(status);
    if (normalized === 'failed') return Number(retention.failedDays);
    if (normalized === 'cancelled') return Number(retention.cancelledDays);
    return Number(retention.doneDays);
}
function expiredForCleanup(status, timestampMs, fallbackMs, now, retention) {
    const normalized = normalizeJobStatus(status);
    if (isUnfinishedJob(normalized)) return false;
    const days = retentionDaysFor(normalized, retention);
    if (!Number.isFinite(days)) return false;
    const base = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : fallbackMs;
    return Number.isFinite(base) && base > 0 && base < now - days * DAY;
}
/** 扫描批次是否已有判分数据（有则绝不自动清理扫描目录）。 */
function scanHasJudgment(base, key) {
    const judgeBase = path.join(base, '工具箱', 'judge');
    if (fs.existsSync(path.join(judgeBase, key, 'graded.json'))) return true;
    const stack = [path.join(judgeBase, 'judgments')];
    while (stack.length > 0) {
        const current = stack.pop();
        if (!fs.existsSync(current)) continue;
        let entries = [];
        try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
            if (entry.isDirectory()) { stack.push(path.join(current, entry.name)); continue; }
            if (entry.name.endsWith('.json') && !entry.name.startsWith('_')) return true;
        }
    }
    return false;
}

function sendJson(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function today() { return new Date().toISOString().slice(0, 10); }

function walk(dir, skipNames = null) {
    let bytes = 0;
    let files = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { bytes, files }; }
    for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (skipNames !== null && skipNames.has(entry.name)) continue;
        if (entry.isDirectory()) {
            const child = walk(full);
            bytes += child.bytes; files += child.files;
        } else {
            try { bytes += fs.statSync(full).size; files += 1; } catch { /* ignore */ }
        }
    }
    return { bytes, files };
}

function listDirs(dir) {
    try { return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name)); } catch { return []; }
}

async function hashFile(file) {
    return new Promise((resolve, reject) => {
        const hash = createHash('sha256');
        const stream = fs.createReadStream(file);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

function uniqueName(dir, base) {
    let candidate = base;
    let index = 1;
    while (fs.existsSync(path.join(dir, candidate))) {
        index += 1;
        candidate = `${base}-${index}`;
    }
    return candidate;
}

export function registerStorage(ctx, options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => console.log(`[storage] ${message}`);
    const writeLog = (message) => { try { log(`[storage] ${message}`); } catch { /* ignore */ } };

    const defaults = {
        autoCleanup: true,
        autoSnapshot: true,
        snapshotMax: 2,
        quotaBytes: 10 * GB,
        highWater: 0.8,
        retention: { previewDays: 7, doneDays: 30, failedDays: 14, cancelledDays: 7, trashDays: 7, inboxDoneDays: 30, buildDays: 30, cardDays: 30 },
        previewKeep: 128
    };
    const RETENTION_KEYS = ['previewDays', 'doneDays', 'failedDays', 'cancelledDays', 'trashDays', 'inboxDoneDays', 'buildDays', 'cardDays'];

    function readSettings() {
        try {
            const raw = JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8'));
            const next = { ...defaults, ...raw };
            const saved = raw && typeof raw.retention === 'object' && raw.retention !== null ? raw.retention : {};
            // retention 深合并（决策 6）：旧 storage.json 缺新字段时自动补默认 30，不因部分提交丢字段
            next.retention = { ...defaults.retention, ...saved };
            return next;
        } catch { return { ...defaults, retention: { ...defaults.retention } }; }
    }
    function saveSettings(next) {
        writeJsonAtomic(settingsFilePath(), next);
        invalidateStorageCache();
    }
    function readState() {
        try { return JSON.parse(fs.readFileSync(stateFilePath(), 'utf8')); } catch { return {}; }
    }
    function saveState(next) {
        writeJsonAtomic(stateFilePath(), next);
        invalidateStorageCache();
    }
    function category(dir) { return walk(dir); }

    // 快照创建 / 恢复 / 清理 串行执行，避免并发互相覆盖或拍到半写文件
    let maintenance = Promise.resolve();
    function withMaintenance(task) {
        const run = maintenance.then(task, task);
        maintenance = run.then(() => {}, () => {});
        return run;
    }

    let statsCache = null;
    function stats() {
        const base = bankRoot();
        const version = storageCacheVersion();
        if (statsCache && statsCache.root === base && statsCache.version === version && Date.now() - statsCache.at < 15000) return statsCache.data;
        const cats = {
            bank: category(path.join(base, 'bank')),
            templates: category(path.join(base, 'templates')),
            drafts: category(path.join(base, '_drafts')),
            inbox: walk(path.join(base, 'inbox'), new Set(['_done'])),
            inboxDone: category(path.join(base, 'inbox', '_done')),
            preview: category(path.join(base, '_preview')),
            build: category(path.join(base, 'build')),
            jobs: category(path.join(base, '工具箱', 'jobs')),
            wordGua: category(path.join(base, '工具箱', 'word-gua')),
            workbench: category(path.join(base, '工具箱', 'workbench')),
            oneStep: category(path.join(base, '工具箱', 'one-step')),
            solveDraft: category(path.join(base, '工具箱', 'solve-draft')),
            judge: category(path.join(base, '工具箱', 'judge')),
            snapshots: category(path.join(base, 'backups', 'snapshots')),
            storage: category(path.join(base, '_storage')),
            trash: category(path.join(base, '_trash'))
        };
        const used = Object.values(cats).reduce((sum, item) => sum + item.bytes, 0);
        const settings = readSettings();
        const limitBytes = Number(settings.quotaBytes) || defaults.quotaBytes;
        const ratio = limitBytes > 0 ? Number((used / limitBytes).toFixed(4)) : 0;
        const highWater = Number(settings.highWater) > 0 ? Number(settings.highWater) : defaults.highWater;
        const quota = { limitBytes, usedBytes: used, ratio, highWater, overHighWater: ratio >= highWater, overQuota: used >= limitBytes };
        const data = {
            root: base, usedBytes: used, quotaBytes: limitBytes, quota, categories: cats, settings,
            snapshots: listSnapshots(),
            jobs: taskEntries().filter((job) => job.toolId !== 'word-gua').map((job) => ({ ...job, bytes: walk(job.dir).bytes }))
        };
        statsCache = { root: base, version, at: Date.now(), data };
        return data;
    }

    function jobKind(dir, fileName = 'job.json', defaultToolId = '') {
        const file = path.join(dir, fileName);
        try {
            const job = JSON.parse(fs.readFileSync(file, 'utf8'));
            return {
                id: job.id ?? path.basename(dir), toolId: job.toolId ?? defaultToolId, status: job.status ?? 'done',
                pinned: job.pinned === true, createdAt: job.createdAt ?? new Date(0).toISOString(),
                updatedAt: job.updatedAt ?? job.createdAt ?? '', dir
            };
        } catch { return null; }
    }

    function taskEntries() {
        const base = bankRoot();
        const found = [];
        const add = (dir, toolId, fileName = 'job.json') => {
            const job = jobKind(dir, fileName, toolId);
            if (job) { if (!job.toolId) job.toolId = toolId; found.push(job); }
        };
        const jobsDir = path.join(base, '工具箱', 'jobs');
        for (const dir of listDirs(jobsDir)) {
            const name = path.basename(dir);
            if (name === '.trash' || name === 'docx' || name.startsWith('.')) continue;
            add(dir, '');
        }
        for (const dir of listDirs(path.join(jobsDir, 'docx'))) add(dir, 'docx-images');
        for (const dir of listDirs(path.join(base, '工具箱', 'word-gua'))) add(dir, 'word-gua');
        for (const dir of listDirs(path.join(base, '工具箱', 'workbench'))) add(dir, 'solve', 'task.json');
        return found;
    }

    function snapshotListRaw() {
        const backups = backupsDir();
        try {
            return fs.readdirSync(backups).filter((name) => name.endsWith('.json')).map((name) => {
                const file = path.join(backups, name);
                try {
                    const id = name.replace(/\.json$/, '');
                    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
                    return { ...data, id, file, zip: data.zip || path.join(backups, `${id}.zip`) };
                } catch { return null; }
            }).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        } catch { return []; }
    }

    function listSnapshots() { return snapshotListRaw().map(({ file, zip, ...item }) => ({ ...item, valid: Boolean(item.sha256 && zip && fs.existsSync(zip)) })); }

    function removeSnapshot(item) {
        for (const target of [item.file, item.zip]) { try { fs.rmSync(target, { force: true }); } catch { /* ignore */ } }
        invalidateStorageCache();
    }

    function enforceSnapshotLimit(keepIds = new Set()) {
        const settings = readSettings();
        const max = Math.max(1, Number(settings.snapshotMax) || 2);
        const all = snapshotListRaw();
        const kept = all.filter((item) => keepIds.has(item.id));
        const others = all.filter((item) => !keepIds.has(item.id));
        const allowed = Math.max(0, max - kept.length);
        for (const item of others.slice(allowed)) removeSnapshot(item);
    }

    async function createSnapshotImpl(includeInbox = false, snapshotOptions = {}) {
        const backups = backupsDir();
        fs.mkdirSync(backups, { recursive: true });
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
        const id = `bank-${stamp}-${randomUUID().slice(0, 6)}`;
        const work = path.join(jobRoot(), '.snapshot-work', id);
        const zip = path.join(backups, `${id}.zip`);
        const manifestFile = path.join(backups, `${id}.json`);
        fs.mkdirSync(work, { recursive: true });
        const names = ['bank', 'templates', '_drafts', 'index.json', 'index.csv'];
        if (includeInbox) names.splice(3, 0, 'inbox');
        const base = bankRoot();
        const existing = names.filter((name) => fs.existsSync(path.join(base, name)));
        if (existing.length === 0) throw httpError(400, 'nothing-to-snapshot', '没有可备份的题库数据');
        try {
            const packed = await createZip(zip, base, existing);
            const bytes = fs.statSync(zip).size;
            const hash = await hashFile(zip);
            const manifest = {
                id, createdAt: new Date().toISOString(), scope: existing, includeInbox, bytes,
                fileCount: packed.fileCount, sha256: hash, zip,
                excluded: ['_preview', 'build', '工具箱/jobs', '工具箱/word-gua']
            };
            writeJsonAtomic(manifestFile, manifest);
            const keepIds = new Set();
            if (typeof snapshotOptions.keepSnapshotId === 'string' && snapshotOptions.keepSnapshotId !== '') keepIds.add(snapshotOptions.keepSnapshotId);
            enforceSnapshotLimit(keepIds);
            invalidateStorageCache();
            writeLog(`创建快照 ${id} · ${bytes} bytes`);
            return manifest;
        } finally {
            fs.rmSync(work, { recursive: true, force: true });
        }
    }
    function createSnapshot(includeInbox = false) {
        return withMaintenance(() => createSnapshotImpl(includeInbox));
    }

    function cleanupPlan() {
        const settings = readSettings();
        const now = Date.now();
        const base = bankRoot();
        const plan = { preview: [], jobs: [], trash: [], inboxDone: [], build: [], cards: [], storageTrash: [], fileTrash: [], judgeJobs: [], judgeKeys: [], oneStep: [], solveDraft: [], scans: [] };
        // 预览：保留最新的 previewKeep 份，其余按 previewDays
        const previewKeep = Math.max(0, Math.trunc(Number(settings.previewKeep)) || 0);
        const previewCutoff = now - Number(settings.retention.previewDays) * DAY;
        const previewItems = [];
        for (const dir of listDirs(path.join(base, '_preview'))) {
            const item = { dir, name: path.basename(dir), bytes: walk(dir).bytes, mtime: 0 };
            try { item.mtime = fs.statSync(dir).mtimeMs; } catch { item.mtime = 0; }
            previewItems.push(item);
        }
        previewItems.sort((left, right) => right.mtime - left.mtime);
        for (const item of previewItems.slice(previewKeep)) if (item.mtime < previewCutoff) plan.preview.push(item);
        // build/ 每次导出一级目录：按 mtime 超过 buildDays（不跟随符号链接、不碰 bank/ 等）
        const buildRoot = path.join(base, 'build');
        const buildCutoff = now - Number(settings.retention.buildDays) * DAY;
        for (const dir of listDirs(buildRoot)) {
            const item = { dir, name: path.basename(dir), bytes: 0, mtime: 0 };
            try { item.bytes = walk(dir).bytes; item.mtime = fs.statSync(dir).mtimeMs; } catch { continue; }
            if (item.mtime < buildCutoff) plan.build.push(item);
        }
        // 工具箱/judge/cards/card-*：按 job.json.createdAt（缺失/损坏回退目录 mtime）；跳过进行中/等待
        const cardsRoot = path.join(base, '工具箱', 'judge', 'cards');
        const cardsCutoff = now - Number(settings.retention.cardDays) * DAY;
        for (const dir of listDirs(cardsRoot)) {
            const name = path.basename(dir);
            if (!name.startsWith('card-')) continue;
            let status = '';
            let createdAt = 0;
            try {
                const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
                status = String(job?.status ?? '');
                createdAt = Date.parse(job?.createdAt ?? '');
            } catch { /* job.json 缺失/损坏：回退目录 mtime */ }
            if (isUnfinishedJob(status)) continue;
            if (!Number.isFinite(createdAt) || createdAt <= 0) { try { createdAt = fs.statSync(dir).mtimeMs; } catch { createdAt = 0; } }
            if (createdAt < cardsCutoff) plan.cards.push({ dir, name, bytes: walk(dir).bytes, createdAt, status });
        }
        for (const job of taskEntries()) {
            if (isUnfinishedJob(job.status) || job.pinned) continue;
            const ageDays = (now - Date.parse(job.updatedAt || job.createdAt)) / DAY;
            const limit = job.status === 'failed' ? settings.retention.failedDays : job.status === 'cancelled' ? settings.retention.cancelledDays : settings.retention.doneDays;
            if (Number.isFinite(ageDays) && ageDays > limit) plan.jobs.push({ ...job, bytes: walk(job.dir).bytes, ageDays });
        }
        // 其余异步任务目录（2026-12-24 统一纳入保留期与锁保护；均为已结束任务才允许清理）
        const retention = settings.retention;
        // 判卷任务：工具箱/judge/judge-*.json（单文件任务，数据目录 judge/<tag> 不在此清理）
        const judgeRootDir = path.join(base, '工具箱', 'judge');
        let judgeNames = [];
        try { judgeNames = fs.readdirSync(judgeRootDir); } catch { /* ignore */ }
        for (const name of judgeNames) {
            if (!/^judge-[A-Za-z0-9._-]+\.json$/.test(name)) continue;
            const file = path.join(judgeRootDir, name);
            let stat; try { stat = fs.statSync(file); } catch { continue; }
            if (!stat.isFile()) continue;
            let job = null;
            try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
            const status = normalizeJobStatus(job?.status);
            if (isUnfinishedJob(status)) continue;
            const ts = toMs(job?.updatedAt ?? job?.finishedAt ?? job?.createdAt);
            if (expiredForCleanup(status, ts, stat.mtimeMs, now, retention)) {
                plan.judgeJobs.push({ file, name, bytes: stat.size, status, updatedAt: job?.updatedAt ?? null });
            }
        }
        // 整卷解析任务：工具箱/judge/keys/tasks/<uuid>.json
        const keysTasksDir = path.join(base, '工具箱', 'judge', 'keys', 'tasks');
        let keyNames = []; try { keyNames = fs.readdirSync(keysTasksDir); } catch { /* ignore */ }
        for (const name of keyNames) {
            if (!name.endsWith('.json')) continue;
            const file = path.join(keysTasksDir, name);
            let stat; try { stat = fs.statSync(file); } catch { continue; }
            if (!stat.isFile()) continue;
            let task = null;
            try { task = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
            const status = normalizeJobStatus(task?.status);
            if (isUnfinishedJob(status)) continue;
            const ts = toMs(task?.updatedAt ?? task?.finishedAt ?? task?.startedAt);
            if (expiredForCleanup(status, ts, stat.mtimeMs, now, retention)) {
                plan.judgeKeys.push({ file, name, id: task?.id ?? name.slice(0, -5), bytes: stat.size, status });
            }
        }
        // 智能入库任务目录：工具箱/one-step/<id>/job.json
        for (const dir of listDirs(path.join(base, '工具箱', 'one-step'))) {
            const file = path.join(dir, 'job.json');
            let job = null;
            try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
            const status = normalizeJobStatus(job?.status);
            if (isUnfinishedJob(status)) continue;
            const fallback = (() => { try { return fs.statSync(dir).mtimeMs; } catch { return 0; } })();
            const ts = toMs(job?.updatedAt ?? job?.finishedAt ?? job?.createdAt);
            if (expiredForCleanup(status, ts, fallback, now, retention)) {
                plan.oneStep.push({ dir, name: path.basename(dir), bytes: walk(dir).bytes, status, updatedAt: job?.updatedAt ?? null });
            }
        }
        // 快速求解草稿任务：工具箱/solve-draft/<uuid>.json
        const draftDir = path.join(base, '工具箱', 'solve-draft');
        let draftNames = []; try { draftNames = fs.readdirSync(draftDir); } catch { /* ignore */ }
        for (const name of draftNames) {
            if (!name.endsWith('.json')) continue;
            const file = path.join(draftDir, name);
            let stat; try { stat = fs.statSync(file); } catch { continue; }
            if (!stat.isFile()) continue;
            let task = null;
            try { task = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
            const status = normalizeJobStatus(task?.status);
            if (isUnfinishedJob(status)) continue;
            const ts = toMs(task?.updatedAt ?? task?.finishedAt ?? task?.createdAt);
            if (expiredForCleanup(status, ts, stat.mtimeMs, now, retention)) {
                plan.solveDraft.push({ file, name, id: task?.id ?? name.slice(0, -5), bytes: stat.size, status });
            }
        }
        // 答题卡扫描批次：仅清理失败/已取消、未判分且超期的批次；done 与已判分批次一律保留
        for (const dir of listDirs(path.join(base, '工具箱', 'judge', 'scans'))) {
            const key = path.basename(dir);
            if (!/^[a-f0-9]{12}$/.test(key)) continue;
            let meta = null;
            try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { continue; }
            const status = normalizeJobStatus(meta?.status);
            if (status !== 'failed' && status !== 'cancelled') continue;
            if (scanHasJudgment(base, key)) continue;
            const fallback = (() => { try { return fs.statSync(dir).mtimeMs; } catch { return 0; } })();
            const ts = toMs(meta?.finishedAt ?? meta?.updatedAt ?? meta?.startedAt ?? meta?.uploadedAt ?? meta?.createdAt);
            if (expiredForCleanup(status, ts, fallback, now, retention)) {
                plan.scans.push({ dir, name: key, key, bytes: walk(dir).bytes, status });
            }
        }
        // 工具箱/jobs/.trash：按移入时间（utimes 重置）判定 trashDays
        const trashCutoff = now - Number(settings.retention.trashDays) * DAY;
        for (const dir of listDirs(trashRoot())) {
            let mtime = 0;
            try { mtime = fs.statSync(dir).mtimeMs; } catch { continue; }
            if (mtime < trashCutoff) plan.trash.push({ dir, bytes: walk(dir).bytes });
        }
        // 文件管理器回收站 _trash/files：按 manifest.deletedAt（回退目录 mtime）
        const fileTrashRoot = path.join(base, '_trash', 'files');
        for (const dir of listDirs(fileTrashRoot)) {
            let deletedAt = 0;
            try {
                const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
                deletedAt = Date.parse(manifest?.deletedAt ?? '');
            } catch { /* 坏 manifest 回退 mtime */ }
            if (!Number.isFinite(deletedAt) || deletedAt <= 0) { try { deletedAt = fs.statSync(dir).mtimeMs; } catch { deletedAt = 0; } }
            if (deletedAt < trashCutoff) plan.fileTrash.push({ dir, name: path.basename(dir), bytes: walk(dir).bytes });
        }
        // 手动清理回收站 _trash/storage/<scope>/<batch>/<item>：按条目移入时间
        const storageTrashRoot = path.join(base, '_trash', 'storage');
        for (const scopeDir of listDirs(storageTrashRoot)) {
            for (const batchDir of listDirs(scopeDir)) {
                for (const itemDir of listDirs(batchDir)) {
                    let mtime = 0;
                    try { mtime = fs.statSync(itemDir).mtimeMs; } catch { continue; }
                    if (mtime < trashCutoff) plan.storageTrash.push({ dir: itemDir, bytes: walk(itemDir).bytes });
                }
            }
        }
        // inbox/_done
        const doneDir = path.join(base, 'inbox', '_done');
        let doneNames = [];
        try { doneNames = fs.readdirSync(doneDir); } catch { /* ignore */ }
        for (const name of doneNames) {
            const file = path.join(doneDir, name);
            let mtime = 0;
            try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
            if (now - mtime > Number(settings.retention.inboxDoneDays) * DAY) plan.inboxDone.push({ file, bytes: walk(file).bytes });
        }
        return plan;
    }

    async function cleanupImpl(apply = false) {
        const plan = cleanupPlan();
        let skippedLocked = 0;
        for (const key of ['preview', 'jobs', 'trash', 'inboxDone', 'build', 'cards', 'storageTrash', 'fileTrash', 'judgeJobs', 'judgeKeys', 'oneStep', 'solveDraft', 'scans']) {
            plan[key] = plan[key].filter((item) => {
                if (isLockedPath(item.dir ?? item.file)) { skippedLocked += 1; return false; }
                return true;
            });
        }
        const keys = ['preview', 'jobs', 'trash', 'inboxDone', 'build', 'cards', 'storageTrash', 'fileTrash', 'judgeJobs', 'judgeKeys', 'oneStep', 'solveDraft', 'scans'];
        const plannedBytes = keys.reduce((sum, key) => sum + plan[key].reduce((inner, item) => inner + (item.bytes || 0), 0), 0);
        const result = {
            dryRun: !apply, preview: plan.preview.length, jobs: plan.jobs.length, trash: plan.trash.length,
            inboxDone: plan.inboxDone.length, build: plan.build.length, cards: plan.cards.length,
            storageTrash: plan.storageTrash.length, fileTrash: plan.fileTrash.length,
            judgeJobs: plan.judgeJobs.length, judgeKeys: plan.judgeKeys.length,
            oneStep: plan.oneStep.length, solveDraft: plan.solveDraft.length, scans: plan.scans.length,
            bytes: plannedBytes, skippedLocked, failed: []
        };
        if (!apply) return result;

        const counts = { preview: 0, jobs: 0, trash: 0, inboxDone: 0, build: 0, cards: 0, storageTrash: 0, fileTrash: 0, judgeJobs: 0, judgeKeys: 0, oneStep: 0, solveDraft: 0, scans: 0 };
        let bytes = 0;
        const failed = [];
        const now = Date.now();
        const moveToTrashBin = (dir, item) => {
            const trashRootDir = trashRoot();
            fs.mkdirSync(trashRootDir, { recursive: true });
            const base = `${item.name || item.id || 'item'}-${now.toString(36)}-${randomUUID().slice(0, 4)}`;
            const dest = path.join(trashRootDir, uniqueName(trashRootDir, base));
            fs.renameSync(dir, dest);
            // 重置 mtime：trashDays 必须从移入回收站开始计算（否则沿用旧 mtime 次日即删）
            try { fs.utimesSync(dest, new Date(now), new Date(now)); } catch { /* ignore */ }
        };
        const runRemove = (key, list, handler) => {
            for (const item of list) {
                try { handler(item); counts[key] += 1; bytes += item.bytes || 0; }
                catch (error) { failed.push({ category: key, path: item.dir ?? item.file ?? item.name ?? '', error: String(error?.message ?? error) }); }
            }
        };
        runRemove('preview', plan.preview, (item) => fs.rmSync(item.dir, { recursive: true, force: true }));
        runRemove('jobs', plan.jobs, (item) => moveToTrashBin(item.dir, item));
        runRemove('build', plan.build, (item) => moveToTrashBin(item.dir, item));
        runRemove('cards', plan.cards, (item) => moveToTrashBin(item.dir, item));
        runRemove('judgeJobs', plan.judgeJobs, (item) => fs.rmSync(item.file, { force: true }));
        runRemove('judgeKeys', plan.judgeKeys, (item) => fs.rmSync(item.file, { force: true }));
        runRemove('solveDraft', plan.solveDraft, (item) => fs.rmSync(item.file, { force: true }));
        runRemove('oneStep', plan.oneStep, (item) => moveToTrashBin(item.dir, item));
        runRemove('scans', plan.scans, (item) => moveToTrashBin(item.dir, item));
        runRemove('trash', plan.trash, (item) => fs.rmSync(item.dir, { recursive: true, force: true }));
        runRemove('storageTrash', plan.storageTrash, (item) => fs.rmSync(item.dir, { recursive: true, force: true }));
        runRemove('fileTrash', plan.fileTrash, (item) => fs.rmSync(item.dir, { recursive: true, force: true }));
        runRemove('inboxDone', plan.inboxDone, (item) => fs.rmSync(item.file, { force: true }));
        // 清理 _trash/storage 下已空的分批/范围目录（保留 _trash/storage 根）
        try {
            const storageTrashRoot = path.join(bankRoot(), '_trash', 'storage');
            for (const scopeDir of listDirs(storageTrashRoot)) {
                for (const batchDir of listDirs(scopeDir)) {
                    try { if (fs.readdirSync(batchDir).length === 0) fs.rmdirSync(batchDir); } catch { /* ignore */ }
                }
                try { if (fs.readdirSync(scopeDir).length === 0) fs.rmdirSync(scopeDir); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }

        result.preview = counts.preview; result.jobs = counts.jobs; result.trash = counts.trash;
        result.inboxDone = counts.inboxDone; result.build = counts.build; result.cards = counts.cards;
        result.storageTrash = counts.storageTrash; result.fileTrash = counts.fileTrash;
        result.judgeJobs = counts.judgeJobs; result.judgeKeys = counts.judgeKeys;
        result.oneStep = counts.oneStep; result.solveDraft = counts.solveDraft; result.scans = counts.scans;
        result.bytes = bytes; result.failed = failed;
        invalidateStorageCache();
        writeLog(`清理 · 任务 ${result.jobs} · 预览 ${result.preview} · 回收站 ${result.trash} · _done ${result.inboxDone} · 工程 ${result.build} · 答题卡 ${result.cards} · 回收站存储 ${result.storageTrash} · 回收站文件 ${result.fileTrash} · 失败 ${failed.length} · ${result.bytes} bytes`);
        return result;
    }
    function cleanup(apply = false) { return withMaintenance(() => cleanupImpl(apply)); }

    async function manualCleanupImpl(scope, days) {
        const base = bankRoot();
        const settings = readSettings();
        const fallback = scope === 'build' ? settings.retention.buildDays : scope === 'cards' ? settings.retention.cardDays : 30;
        let effectiveDays = fallback;
        if (days !== undefined && days !== null && days !== '') {
            const value = Number(days);
            if (!Number.isInteger(value) || value < 0 || value > 365) throw httpError(400, 'bad-days', 'days 必须是 0–365 的整数');
            effectiveDays = value;
        }
        const cutoff = Date.now() - effectiveDays * DAY;
        const targets = [];
        if (scope === 'build') targets.push(path.join(base, 'build'));
        if (scope === 'drafts') targets.push(path.join(base, '_drafts'));
        if (scope === 'preview') targets.push(path.join(base, '_preview'));
        if (scope === 'inbox') targets.push(path.join(base, 'inbox'));
        if (scope === 'cards') targets.push(path.join(base, '工具箱', 'judge', 'cards'));
        if (targets.length === 0) throw httpError(400, 'bad-scope', 'scope 必须是 build/drafts/preview/inbox/cards');
        let bytes = 0;
        let items = 0;
        let skippedLocked = 0;
        const failed = [];
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const trash = path.join(base, '_trash', 'storage', scope, stamp);
        const now = Date.now();
        for (const dir of targets) {
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
            if (isLockedPath(dir)) { skippedLocked += 1; continue; }
            for (const entry of entries) {
                if (scope === 'inbox' && entry.name === '_done') continue;
                if (entry.name.startsWith('.')) continue;
                const target = path.join(dir, entry.name);
                try {
                    if (scope === 'cards') {
                        if (!entry.isDirectory() || !entry.name.startsWith('card-')) continue;
                        try {
                            const job = JSON.parse(fs.readFileSync(path.join(target, 'job.json'), 'utf8'));
                            if (isUnfinishedJob(String(job?.status ?? ''))) continue;
                        } catch { /* 无 job.json 按 mtime 处理 */ }
                    }
                    // 子项锁（自身或祖先）都必须跳过，不能只看 scope 根
                    if (isLockedPath(target)) { skippedLocked += 1; continue; }
                    const stat = fs.statSync(target);
                    if (stat.mtimeMs <= cutoff) {
                        const size = walk(target).bytes;
                        fs.mkdirSync(trash, { recursive: true });
                        const dest = path.join(trash, uniqueName(trash, `${entry.name}-${randomUUID().slice(0, 4)}`));
                        fs.renameSync(target, dest);
                        // 重置移入时间，回收站宽限期从此刻起算
                        try { fs.utimesSync(dest, new Date(now), new Date(now)); } catch { /* ignore */ }
                        bytes += size;
                        items += 1;
                    }
                } catch (error) {
                    failed.push({ name: entry.name, error: String(error?.message ?? error) });
                }
            }
        }
        invalidateStorageCache();
        return { scope, days: effectiveDays, bytes, items, skippedLocked, failed, trash: items > 0 ? trash : null };
    }
    function manualCleanup(scope, days) { return withMaintenance(() => manualCleanupImpl(scope, days)); }

    async function restoreSnapshot(item) {
        // 1. 校验 ctx：manifest 声明的 scope 白名单 + sha256 必须与 zip 一致
        const scopes = Array.isArray(item.scope) ? item.scope.filter((scope) => SNAPSHOT_SCOPES.has(scope)) : [];
        if (scopes.length === 0) throw httpError(400, 'snapshot-invalid', '快照 manifest 缺少可恢复范围');
        if (!item.sha256) throw httpError(400, 'snapshot-invalid', '快照缺少 sha256 校验值');
        const actual = await hashFile(item.zip);
        if (actual !== item.sha256) throw httpError(409, 'snapshot-corrupt', '快照校验失败（sha256 不一致），已拒绝恢复');
        const work = path.join(jobRoot(), '.restore', `${item.id}-${randomUUID().slice(0, 8)}`);
        try {
            // 2. 先完整解压到工作目录（校验 ZIP 中央目录/CRC），再动真源
            await extractZip(item.zip, work);
            // 3. 恢复前自动保护快照（失败则中止恢复；空库无可备份时跳过）
            //    保留正在恢复的快照本身，避免轮转把它删掉
            let protection = null;
            try { protection = await createSnapshotImpl(false, { keepSnapshotId: item.id }); }
            catch (error) {
                if (error?.code === 'nothing-to-snapshot') protection = null;
                else throw httpError(500, 'protect-snapshot-failed', `恢复前自动保护快照失败：${error?.message ?? error}`);
            }
            // 4. 逐 scope 切换（旧目录先挪走；失败回滚已应用的 scope）
            const base = bankRoot();
            const applied = [];
            try {
                for (const scope of scopes) {
                    const from = path.join(work, scope);
                    if (!fs.existsSync(from)) continue;
                    const to = path.join(base, scope);
                    const old = `${to}.pb-restore-old-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`;
                    let movedOld = false;
                    if (fs.existsSync(to)) { fs.renameSync(to, old); movedOld = true; }
                    try {
                        fs.mkdirSync(path.dirname(to), { recursive: true });
                        fs.cpSync(from, to, { recursive: true, force: true });
                    } catch (error) {
                        try { fs.rmSync(to, { recursive: true, force: true }); } catch { /* ignore */ }
                        if (movedOld) { try { fs.renameSync(old, to); } catch { /* ignore */ } }
                        throw error;
                    }
                    applied.push({ to, old: movedOld ? old : null });
                }
            } catch (error) {
                for (const entry of applied.reverse()) {
                    try { fs.rmSync(entry.to, { recursive: true, force: true }); } catch { /* ignore */ }
                    if (entry.old) { try { fs.renameSync(entry.old, entry.to); } catch { /* ignore */ } }
                }
                throw error;
            }
            for (const entry of applied) if (entry.old) { try { fs.rmSync(entry.old, { recursive: true, force: true }); } catch { /* ignore */ } }
            // 5. 索引与磁盘对齐
            let indexItems = null;
            try { const index = v1Indexer.rebuildIndex(v1Paths.layout(base)); indexItems = Array.isArray(index?.items) ? index.items.length : null; }
            catch (error) { writeLog(`恢复后重建索引失败：${error?.message ?? error}`); }
            invalidateStorageCache();
            writeLog(`恢复快照 ${item.id}（保护快照 ${protection?.id ?? '无'}）`);
            return { protectionSnapshot: protection?.id ?? null, indexItems };
        } finally {
            try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    }

    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        if (parts.length === 0 && req.method === 'GET') { sendJson(res, 200, { ok: true, ...stats() }); return; }
        if (parts[0] === 'settings' && req.method === 'POST') {
            try {
                const body = await readJsonBody(req, { limit: 1024 * 1024 });
                const current = readSettings();
                const next = { ...current, ...body };
                if (body && Object.prototype.hasOwnProperty.call(body, 'retention')) {
                    const patch = body.retention;
                    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
                        sendJson(res, 400, { ok: false, code: 'bad-retention', field: 'retention', message: 'retention 必须是对象' });
                        return;
                    }
                    const merged = { ...current.retention };
                    for (const key of RETENTION_KEYS) {
                        if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
                        const value = patch[key];
                        if (!Number.isInteger(value) || value < 1 || value > 365) {
                            sendJson(res, 400, { ok: false, code: 'bad-retention', field: `retention.${key}`, message: `${key} 必须是 1–365 的整数` });
                            return;
                        }
                        merged[key] = value;
                    }
                    next.retention = merged;
                }
                if (Object.prototype.hasOwnProperty.call(body, 'snapshotMax')) {
                    const value = body.snapshotMax;
                    if (!Number.isInteger(value) || value < 1 || value > 50) {
                        sendJson(res, 400, { ok: false, code: 'bad-snapshot-max', field: 'snapshotMax', message: 'snapshotMax 必须是 1–50 的整数' });
                        return;
                    }
                }
                if (Object.prototype.hasOwnProperty.call(body, 'quotaBytes')) {
                    const value = body.quotaBytes;
                    if (!Number.isFinite(value) || value < 0) {
                        sendJson(res, 400, { ok: false, code: 'bad-quota', field: 'quotaBytes', message: 'quotaBytes 必须是非负数' });
                        return;
                    }
                }
                saveSettings(next);
                sendJson(res, 200, { ok: true, settings: readSettings() });
            } catch (error) { sendJson(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'bad-request', error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] === 'cleanup' && parts[1] === 'preview' && req.method === 'POST') {
            try { sendJson(res, 200, { ok: true, ...(await cleanup(false)) }); }
            catch (error) { sendJson(res, errorStatus(error, 500), { ok: false, code: error?.code ?? 'cleanup-failed', error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] === 'cleanup' && req.method === 'POST') {
            try {
                const body = await readJsonBody(req, { limit: 1024 * 1024 });
                const result = body.scope ? await manualCleanup(body.scope, body.days) : await cleanup(true);
                sendJson(res, 200, { ok: true, ...result });
            } catch (error) { sendJson(res, errorStatus(error, 500), { ok: false, code: error?.code ?? 'cleanup-failed', error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] === 'snapshots' && parts.length === 1 && req.method === 'GET') { sendJson(res, 200, { ok: true, snapshots: listSnapshots() }); return; }
        if (parts[0] === 'snapshots' && parts.length === 1 && req.method === 'POST') {
            try {
                const body = await readJsonBody(req, { limit: 1024 * 1024 }).catch(() => ({}));
                const snapshot = await createSnapshot(body.includeInbox === true);
                sendJson(res, 200, { ok: true, snapshot });
            } catch (error) { sendJson(res, errorStatus(error, 500), { ok: false, code: error?.code ?? 'snapshot-failed', error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] === 'snapshots' && parts[1] && parts[2] === 'download' && req.method === 'GET') {
            const item = snapshotListRaw().find((entry) => entry.id === parts[1]);
            if (!item || !fs.existsSync(item.zip)) { sendJson(res, 404, { ok: false, code: 'not-found', error: '快照文件不存在' }); return; }
            let stat;
            try { stat = fs.statSync(item.zip); } catch { sendJson(res, 404, { ok: false, code: 'not-found', error: '快照文件不存在' }); return; }
            res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${path.basename(item.id)}.zip"`, 'content-length': stat.size, 'cache-control': 'no-store' });
            pipeStream(res, fs.createReadStream(item.zip));
            return;
        }
        if (parts[0] === 'snapshots' && parts[1] && parts[2] === 'restore' && req.method === 'POST') {
            const item = snapshotListRaw().find((entry) => entry.id === parts[1]);
            if (!item || !fs.existsSync(item.zip)) { sendJson(res, 404, { ok: false, code: 'not-found', error: '快照文件不存在' }); return; }
            try {
                const result = await withMaintenance(() => restoreSnapshot(item));
                sendJson(res, 200, { ok: true, id: item.id, ...result });
            } catch (error) {
                sendJson(res, errorStatus(error, 500), { ok: false, code: error?.code ?? 'restore-failed', error: String(error?.message ?? error) });
            }
            return;
        }
        if (parts[0] === 'snapshots' && parts[1] && req.method === 'DELETE') {
            const item = snapshotListRaw().find((entry) => entry.id === parts[1]);
            if (!item) { sendJson(res, 404, { ok: false, code: 'not-found', error: '快照不存在' }); return; }
            await withMaintenance(async () => { removeSnapshot(item); });
            sendJson(res, 200, { ok: true });
            return;
        }
        sendJson(res, 404, { ok: false, code: 'not-found', error: '没有存储接口' });
    }

    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'physics-bank-v2: storage');

    // 每天首次启动：60 秒后清理；10 秒后快照；不阻塞前台。
    const state = readState();
    const day = today();
    const timers = [];
    ctx.effect(() => () => { for (const timer of timers) clearTimeout(timer); }, 'physics-bank-v2: storage dispose');
    if (state.lastCleanupDate !== day && readSettings().autoCleanup) {
        timers.push(setTimeout(async () => {
            try { const result = await cleanup(true); saveState({ ...readState(), lastCleanupDate: day, lastCleanup: new Date().toISOString(), lastResult: result }); log(`自动清理：${result.jobs} 任务 / ${result.preview} 预览 / ${result.build} 工程 / ${result.cards} 答题卡`); }
            catch (error) { log(`自动清理失败：${error?.message ?? error}`); }
        }, 60000));
    }
    if (state.lastSnapshotDate !== day && readSettings().autoSnapshot) {
        timers.push(setTimeout(async () => {
            try { const snapshot = await createSnapshot(false); saveState({ ...readState(), lastSnapshotDate: day, lastSnapshot: snapshot.id }); log(`自动快照：${snapshot.id}`); }
            catch (error) { log(`自动快照失败：${error?.message ?? error}`); }
        }, 10000));
    }
    for (const timer of timers) if (typeof timer.unref === 'function') timer.unref();
    return { PREFIX, root: jobRoot(), createSnapshot, cleanup, stats, invalidateStats: invalidateStorageCache };
}
