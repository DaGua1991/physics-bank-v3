/**
 * v4 内存索引 store（M1 · CR-01）。
 *
 * 职责：快照加载 → 内存结构 → 后台核对 → 增量（upsert/remove）→ 节流落盘 → 全量重建（同步/异步）。
 * 对外两副面孔：
 *   1) v3 通过 hook.cjs 调 ensure / rebuildFull / findByFingerprint / listItems / applyDelta —— 返回形状与 v3 indexer 一致；
 *   2) v4 通过 status() / reindex() / reconcile() 做运维观测。
 * 约束：条目构造一律走 v3 indexer 的 entryOf / collectIndex，字段逻辑只有一份。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import hook from './hook.cjs';
import { GramIndex, buildHaystack } from './text-index.mjs';
import { queryList, buildFacets } from './query.mjs';
import { INDEX_VERSION, readState, writeSnapshot, checksumOfItems, stateFileOf } from './snapshot.mjs';

const require = createRequire(import.meta.url);
const v3Indexer = () => require('../../v1/lib/host/indexer.cjs');

const SIMPLE_FIELDS = ['board', 'type', 'source', 'track', 'stage', 'kind', 'review', 'answerSource'];
const SIMPLE_COUNT_FIELDS = ['tags'];

function emptyCounts() {
    return {
        board: new Map(),
        type: new Map(),
        source: new Map(),
        tags: new Map(),
        track: new Map(),
        stage: new Map(),
        kind: new Map(),
        review: new Map(),
        answerSource: new Map(),
        difficulty: new Map()
    };
}

/** 与 v3 collectIndex 的排序完全一致：created 降序，同刻 id 降序。 */
function compareItems(a, b) {
    const byTime = String(b?.created ?? '').localeCompare(String(a?.created ?? ''));
    return byTime !== 0 ? byTime : String(b?.id ?? '').localeCompare(String(a?.id ?? ''));
}

function statOfSync(bankDir, id) {
    const dir = path.join(bankDir, id);
    const one = (file) => {
        try {
            const stat = fs.statSync(path.join(dir, file));
            return [Math.round(stat.mtimeMs), stat.size];
        } catch {
            return [0, 0];
        }
    };
    const meta = one('meta.yml');
    const tex = one('q.tex');
    return [meta[0], meta[1], tex[0], tex[1]];
}

async function statOfAsync(bankDir, id) {
    const dir = path.join(bankDir, id);
    const one = async (file) => {
        try {
            const stat = await fs.promises.stat(path.join(dir, file));
            return [Math.round(stat.mtimeMs), stat.size];
        } catch {
            return [0, 0];
        }
    };
    const [meta, tex] = await Promise.all([one('meta.yml'), one('q.tex')]);
    return [meta[0], meta[1], tex[0], tex[1]];
}

function sameStat(a, b) {
    if (!a || !b) return false;
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

const yieldNow = () => new Promise((resolve) => setImmediate(resolve));

/** 大构建/重建完成后尽量触发一次 GC（V8 无公开 GC API，用 --expose_gc 的官方技巧；失败则忽略）。 */
function tryGc() {
    try {
        v8.setFlagsFromString('--expose_gc');
        vm.runInNewContext('gc')();
    } catch { /* 忽略：靠 V8 自己回收 */ }
}

export class IndexStore {
    constructor({ dirs, stateDir, log = () => {}, saveThrottleMs = 5000, reconcileDelayMs = 30000, reconcileIntervalMs = 30 * 60 * 1000, autoTimers = true, autoGrams = true }) {
        this.dirs = dirs;
        this.bankDir = path.resolve(dirs.bank);
        this.stateDir = stateDir;
        this.log = log;
        this.saveThrottleMs = saveThrottleMs;
        this.reconcileDelayMs = reconcileDelayMs;
        this.reconcileIntervalMs = reconcileIntervalMs;
        this.autoTimers = autoTimers;
        this.autoGrams = autoGrams;

        this.ready = false;
        this.building = false;
        this.rebuilding = false;
        this.gramsReady = false;

        this.items = [];
        this.idToIdx = new Map();
        this.freeIdx = [];
        this.orderIdx = [];
        this.rank = new Int32Array(0);
        this.size = 0;

        this.buckets = new Map();
        this.counts = emptyCounts();
        this.knowledgeCounts = new Map();
        this.knowledgeKeysSet = new Set();
        this.knowledgeKeys = [];
        this.catalogKeysSet = new Set();
        this.catalogKeys = [];

        this.hayFull = [];
        this.grams = null;

        this.fp = new Map();
        this.brokenById = new Map();
        this.seq = 0;
        this.stats = new Map();
        this.shape = '';

        this.builtAt = null;
        this.lastReconcileAt = null;
        this.lastReconcile = null;
        this.lastSave = null;

        this._saveTimer = null;
        this._reconciling = false;
        this._gramsEpoch = 0;
        this._viewCache = null;
        this._timers = [];
    }

    // ———————————————————————— 生命周期 ————————————————————————

    /** 同步启动：能读快照就立即可用并后台建 gram；否则后台全量构建。返回是否就绪。 */
    start() {
        const loaded = this._loadFromDisk();
        if (loaded) {
            this.ready = true;
            this._startGramsBuild();
            if (this.autoTimers) this._scheduleReconcile(this.stats.size === 0 ? 1500 : this.reconcileDelayMs);
            return true;
        }
        this.building = true;
        this._buildAllAsync().catch((error) => {
            this.building = false;
            this.log(`[v4-index] 全量构建失败：${error?.stack ?? error}`);
        });
        return false;
    }

    stop() {
        for (const timer of this._timers) {
            clearTimeout(timer);
            clearInterval(timer);
        }
        this._timers = [];
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
        }
    }

    /** v3 侧判断：本次 dirs 是否归本 store 管（未就绪即返回 false → v3 走原逻辑）。 */
    supports(dirs) {
        return Boolean(this.ready && dirs && dirs.bank && path.resolve(dirs.bank) === this.bankDir);
    }

    _loadFromDisk() {
        try {
            const indexer = v3Indexer();
            const index = indexer.readIndex(this.dirs); // v3 的合法性校验（version + shape）
            if (!index) return false;
            const state = readState(this.stateDir);
            if (state) {
                if (path.resolve(state.bankRoot ?? '') !== this.bankDir) return false;
                if (state.count !== index.items.length) return false;
                if (state.checksum !== checksumOfItems(index.items)) return false;
                this.stats = new Map(Object.entries(state.stats ?? {}));
                this.builtAt = state.builtAt ?? index.generatedAt ?? null;
                this.lastReconcileAt = state.reconciledAt ?? null;
            }
            this.shape = index.shape ?? '';
            this._installFromItems(index.items, { seq: index.seq ?? 0, broken: index.broken ?? [], builtAt: index.generatedAt ?? new Date().toISOString() });
            return true;
        } catch (error) {
            this.log(`[v4-index] 读快照失败，转全量构建：${String(error?.message ?? error)}`);
            return false;
        }
    }

    async _buildAllAsync() {
        const startedAt = Date.now();
        const indexer = v3Indexer();
        const names = await this._listBankDirs();
        const items = [];
        const broken = [];
        const stats = new Map();
        for (let i = 0; i < names.length; i += 300) {
            for (let j = i; j < Math.min(names.length, i + 300); j += 1) {
                const name = names[j];
                const res = indexer.entryOf(this.dirs, name);
                if (res.error) broken.push({ id: name, error: res.error });
                else items.push(res.item);
                stats.set(name, statOfSync(this.bankDir, name));
            }
            if ((i / 300) % 15 === 0) tryGc();
            await yieldNow();
        }
        this._installFromItems(items, { seq: 0, broken, builtAt: new Date().toISOString() });
        this.shape = this._shapeFromV3();
        this.stats = stats;
        this.ready = true;
        this.building = false;
        this.log(`[v4-index] 全量构建完成：${items.length} 题，broken ${broken.length}，用时 ${Date.now() - startedAt}ms`);
        this._writeSnapshotNow();
        this._startGramsBuild();
        tryGc();
        if (this.autoTimers) this._scheduleReconcile(this.reconcileDelayMs);
    }

    async _listBankDirs() {
        try {
            const entries = await fs.promises.readdir(this.bankDir, { withFileTypes: true });
            return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name);
        } catch {
            return [];
        }
    }

    _shapeFromV3() {
        // 与 v3 的 ITEM_SHAPE 对齐：用空目录扫一次拿 shape 串（不扫全库）
        if (this.shape) return this.shape;
        let tmp = null;
        try {
            tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-shape-'));
            const index = v3Indexer().collectIndex({ ...this.dirs, bank: tmp });
            return index.shape ?? '';
        } catch {
            return this.shape;
        } finally {
            if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
        }
    }

    // ———————————————————————— 内部结构维护 ————————————————————————

    _resetStructures() {
        this.items = [];
        this.idToIdx = new Map();
        this.freeIdx = [];
        this.orderIdx = [];
        this.rank = new Int32Array(0);
        this.size = 0;
        this.buckets = new Map();
        this.counts = emptyCounts();
        this.knowledgeCounts = new Map();
        this.knowledgeKeysSet = new Set();
        this.knowledgeKeys = [];
        this.catalogKeysSet = new Set();
        this.catalogKeys = [];
        this.hayFull = [];
        this.hayPublic = [];
        this.grams = null;
        this.gramsReady = false;
        this.fp = new Map();
        this.seq = 0;
        this._viewCache = null;
        this._facetsCache = null;
    }

    _installFromItems(items, { seq = 0, broken = [], builtAt = null } = {}) {
        this._resetStructures();
        for (const item of broken) this.brokenById.set(item.id, item.error ?? 'broken');
        for (let idx = 0; idx < items.length; idx += 1) {
            const item = items[idx];
            this.items[idx] = item;
            this.idToIdx.set(item.id, idx);
            this._addStructures(idx, item);
        }
        this.size = items.length;
        this._facetsCache = null;
        const order = [];
        for (let idx = 0; idx < items.length; idx += 1) order.push(idx);
        order.sort((a, b) => compareItems(this.items[a], this.items[b]));
        this.orderIdx = order;
        this._rebuildRank();
        if (seq > 0) this.seq = Math.max(this.seq, seq);
        this.builtAt = builtAt;
        this.knowledgeKeys = [...this.knowledgeKeysSet].sort();
        this.catalogKeys = [...this.catalogKeysSet].sort();
    }

    _bucketAdd(field, value, idx) {
        let map = this.buckets.get(field);
        if (!map) {
            map = new Map();
            this.buckets.set(field, map);
        }
        let bucket = map.get(value);
        if (!bucket) {
            bucket = new Set();
            map.set(value, bucket);
        }
        bucket.add(idx);
    }

    _bucketDel(field, value, idx) {
        const map = this.buckets.get(field);
        if (!map) return;
        const bucket = map.get(value);
        if (!bucket) return;
        bucket.delete(idx);
        if (bucket.size === 0) map.delete(value);
    }

    _countBump(field, value, delta) {
        if (value === null || value === undefined || value === '') return;
        const map = this.counts[field];
        const next = (map.get(value) ?? 0) + delta;
        if (next <= 0) map.delete(value);
        else map.set(value, next);
    }

    _knowledgeBump(kp, delta, idx) {
        const bare = kp.id !== '' ? kp.id : kp.name;
        if (!bare) return;
        const key = kp.library !== undefined && kp.library !== '' ? `${kp.library}:${bare}` : bare;
        const found = this.knowledgeCounts.get(key);
        if (delta > 0) {
            if (!found) {
                this.knowledgeCounts.set(key, { value: key, label: kp.name !== '' ? kp.name : key, library: kp.library ?? '', path: Array.isArray(kp.path) ? kp.path : [], count: 1 });
            } else {
                found.count += 1;
            }
            this._bucketAdd('knowledge', key, idx);
            if (key !== bare) this._bucketAdd('knowledge', bare, idx);
            this.knowledgeKeysSet.add(bare);
        } else {
            if (!found) return;
            found.count -= 1;
            if (found.count <= 0) this.knowledgeCounts.delete(key);
            this._bucketDel('knowledge', key, idx);
            if (key !== bare) this._bucketDel('knowledge', bare, idx);
        }
    }

    _addStructures(idx, item) {
        for (const field of SIMPLE_FIELDS) {
            const value = item[field];
            if (value) {
                this._countBump(field, value, 1);
                this._bucketAdd(field, value, idx);
            }
        }
        for (const field of SIMPLE_COUNT_FIELDS) {
            for (const value of item[field] ?? []) {
                if (value) {
                    this._countBump(field, value, 1);
                    this._bucketAdd(field, value, idx);
                }
            }
        }
        const diff = item.difficulty;
        if (diff !== null && diff !== undefined && diff !== '') {
            const key = String(diff);
            this.counts.difficulty.set(key, (this.counts.difficulty.get(key) ?? 0) + 1);
            this._bucketAdd('difficulty', key, idx);
        }
        for (const kp of item.knowledge ?? []) this._knowledgeBump(kp, 1, idx);
        for (const cp of item.catalog ?? []) {
            const id = String(cp?.id ?? '');
            if (id) {
                this._bucketAdd('catalog', id, idx);
                this.catalogKeysSet.add(id);
            }
        }
        if (item.fingerprint) this.fp.set(item.fingerprint, idx);
        this.hayFull[idx] = buildHaystack(item);
        this.hayPublic[idx] = buildHaystack(item, { publicOnly: true });
        const match = /^[A-Za-z]+-(\d{4})-(\d+)$/.exec(String(item.id ?? ''));
        if (match) this.seq = Math.max(this.seq, Number(match[2]));
        if (this.gramsReady && this.grams) this.grams.addDoc(idx, this.hayFull[idx]);
    }

    _removeStructures(idx, item) {
        for (const field of SIMPLE_FIELDS) {
            const value = item[field];
            if (value) {
                this._countBump(field, value, -1);
                this._bucketDel(field, value, idx);
            }
        }
        for (const field of SIMPLE_COUNT_FIELDS) {
            for (const value of item[field] ?? []) {
                if (value) {
                    this._countBump(field, value, -1);
                    this._bucketDel(field, value, idx);
                }
            }
        }
        const diff = item.difficulty;
        if (diff !== null && diff !== undefined && diff !== '') {
            const key = String(diff);
            const next = (this.counts.difficulty.get(key) ?? 0) - 1;
            if (next <= 0) this.counts.difficulty.delete(key);
            else this.counts.difficulty.set(key, next);
            this._bucketDel('difficulty', key, idx);
        }
        for (const kp of item.knowledge ?? []) this._knowledgeBump(kp, -1, idx);
        for (const cp of item.catalog ?? []) {
            const id = String(cp?.id ?? '');
            if (id) this._bucketDel('catalog', id, idx);
        }
        if (item.fingerprint && this.fp.get(item.fingerprint) === idx) this.fp.delete(item.fingerprint);
        if (this.gramsReady && this.grams) this.grams.removeDoc(idx, this.hayFull[idx]);
        this.hayFull[idx] = undefined;
        this.hayPublic[idx] = undefined;
    }

    _rebuildRank() {
        const rank = new Int32Array(this.items.length);
        for (let pos = 0; pos < this.orderIdx.length; pos += 1) rank[this.orderIdx[pos]] = pos;
        this.rank = rank;
    }

    _orderInsert(idx) {
        const item = this.items[idx];
        const order = this.orderIdx;
        let lo = 0;
        let hi = order.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            // compareItems(a,b)<0 表示 a 应排在 b 前面 → item 应插在 mid 之前（lower_bound）
            if (compareItems(item, this.items[order[mid]]) < 0) hi = mid;
            else lo = mid + 1;
        }
        order.splice(lo, 0, idx);
    }

    _orderRemove(idx) {
        const pos = this.orderIdx.indexOf(idx);
        if (pos >= 0) this.orderIdx.splice(pos, 1);
    }

    // ———————————————————————— 增量写入 ————————————————————————

    /**
     * v3 写路径的完成回调入口。upsert/remove 都是题目目录名（=题目编号）。
     * @returns {{upserted:number, removed:number, broken:number}}
     */
    applyDelta(dirs, { upsert = [], remove = [] } = {}) {
        if (!this.ready) return { upserted: 0, removed: 0, broken: 0, skipped: 'not-ready' };
        const indexer = v3Indexer();
        let removed = 0;
        let upserted = 0;
        let broken = 0;

        for (const raw of remove ?? []) {
            const name = String(raw);
            const idx = this.idToIdx.get(name);
            if (idx === undefined) continue;
            this._removeAt(idx);
            this.brokenById.delete(name);
            this.stats.delete(name);
            removed += 1;
        }

        for (const raw of upsert ?? []) {
            const name = String(raw);
            let res;
            try {
                res = indexer.entryOf(this.dirs, name);
            } catch (error) {
                res = { error: String(error?.message ?? error) };
            }
            const existingIdx = this.idToIdx.get(name);
            if (!res || res.error) {
                this.brokenById.set(name, res?.error ?? 'broken');
                if (existingIdx !== undefined) {
                    this._removeAt(existingIdx);
                    removed += 1;
                }
                broken += 1;
                continue;
            }
            const item = res.item;
            this.brokenById.delete(name);
            if (existingIdx !== undefined) {
                this._removeStructures(existingIdx, this.items[existingIdx]);
                this.items[existingIdx] = item;
                this._addStructures(existingIdx, item);
                // 排序键（created/id）变了要挪位置
                const pos = this.orderIdx.indexOf(existingIdx);
                if (pos >= 0) this.orderIdx.splice(pos, 1);
                this._orderInsert(existingIdx);
            } else {
                const idx = this.freeIdx.length > 0 ? this.freeIdx.pop() : this.items.length;
                this.items[idx] = item;
                this.idToIdx.set(name, idx);
                this._addStructures(idx, item);
                this._orderInsert(idx);
                this.size += 1;
            }
            this.stats.set(name, statOfSync(this.bankDir, name));
            upserted += 1;
        }

        if (upserted > 0 || removed > 0) {
            this.knowledgeKeys = [...this.knowledgeKeysSet].sort();
            this.catalogKeys = [...this.catalogKeysSet].sort();
            this._rebuildRank();
            this._viewCache = null;
            this._facetsCache = null;
            this._gramsEpoch += 1;
            this.scheduleSave();
        }
        return { upserted, removed, broken };
    }

    _removeAt(idx) {
        const item = this.items[idx];
        if (!item) return;
        this._removeStructures(idx, item);
        this.idToIdx.delete(item.id);
        this.items[idx] = null;
        this._orderRemove(idx);
        this.freeIdx.push(idx);
        this.size -= 1;
    }

    // ———————————————————————— 读接口（供 v3 委派） ————————————————————————

    /** 分面视图（只在增量后失效，平时零成本复用）。 */
    getFacets() {
        if (this._facetsCache === null) this._facetsCache = buildFacets(this);
        return this._facetsCache;
    }

    _itemsView() {
        if (this._viewCache === null) {
            const out = [];
            for (const idx of this.orderIdx) {
                const item = this.items[idx];
                if (item) out.push(item);
            }
            this._viewCache = out;
        }
        return this._viewCache;
    }

    brokenList() {
        return [...this.brokenById.entries()].map(([id, error]) => ({ id, error }));
    }

    ensure() {
        return {
            version: INDEX_VERSION,
            shape: this.shape,
            generatedAt: this.builtAt,
            seq: this.seq,
            items: this._itemsView(),
            broken: this.brokenList()
        };
    }

    findByFingerprint(dirs, fingerprint) {
        if (typeof fingerprint !== 'string' || fingerprint === '') return null;
        const idx = this.fp.get(fingerprint);
        return idx === undefined ? null : this.items[idx] ?? null;
    }

    listItems(dirs, filters = {}, options = {}) {
        return queryList(this, filters, options);
    }

    // ———————————————————————— 重建 / 核对 ————————————————————————

    /** 同步全量重建（v3 rebuildIndex 委派 + /items/rebuild 用）。返回 v3 形状索引对象。 */
    rebuildFull(dirs) {
        const indexer = v3Indexer();
        const index = indexer.collectIndex(this.dirs);
        this._installFromItems(index.items, { seq: index.seq ?? 0, broken: index.broken ?? [], builtAt: index.generatedAt ?? new Date().toISOString() });
        this.shape = index.shape ?? this.shape;
        this.stats = new Map();
        for (const item of index.items) this.stats.set(item.id, statOfSync(this.bankDir, item.id));
        this.ready = true;
        this.building = false;
        this._writeSnapshotNow();
        this._startGramsBuild();
        return this.ensure();
    }

    /** 后台全量重建（POST /admin/reindex）——分片让出事件循环，完成后热替换。 */
    async reindex(mode = 'full') {
        if (mode === 'reconcile') {
            const res = await this.reconcile();
            return { mode, ...res };
        }
        if (this.rebuilding) return { mode, busy: true };
        this.rebuilding = true;
        const startedAt = Date.now();
        try {
            const indexer = v3Indexer();
            const names = await this._listBankDirs();
            const items = [];
            const broken = [];
            const stats = new Map();
            for (let i = 0; i < names.length; i += 300) {
                for (let j = i; j < Math.min(names.length, i + 300); j += 1) {
                    const name = names[j];
                    const res = indexer.entryOf(this.dirs, name);
                    if (res.error) broken.push({ id: name, error: res.error });
                    else items.push(res.item);
                    stats.set(name, statOfSync(this.bankDir, name));
                }
                if ((i / 300) % 15 === 0) tryGc();
                await yieldNow();
            }
            // 热替换：先装新结构，再换引用（查询中的旧请求拿到的仍是旧数组，不被打断）
            this._installFromItems(items, { seq: 0, broken, builtAt: new Date().toISOString() });
            this.shape = this._shapeFromV3();
            this.stats = stats;
            this.ready = true;
            this._writeSnapshotNow();
            this._startGramsBuild();
            tryGc();
            return { mode: 'full', count: items.length, broken: broken.length, ms: Date.now() - startedAt };
        } finally {
            this.rebuilding = false;
        }
    }

    async reconcile() {
        if (this._reconciling || !this.ready) return { skipped: true };
        this._reconciling = true;
        const startedAt = Date.now();
        try {
            const names = await this._listBankDirs();
            const present = new Set(names);
            const upsert = [];
            const remove = [];
            let added = 0;
            let statChanged = 0;
            for (const id of [...this.idToIdx.keys()]) {
                if (!present.has(id)) remove.push(id);
            }
            for (const name of names) {
                if (!this.idToIdx.has(name)) { upsert.push(name); added += 1; }
            }
            const statsUnknown = this.stats.size === 0;
            let filled = 0;
            for (let i = 0; i < names.length; i += 400) {
                const batch = names.slice(i, i + 400);
                const nextStats = await Promise.all(batch.map((name) => statOfAsync(this.bankDir, name)));
                for (let k = 0; k < batch.length; k += 1) {
                    const name = batch[k];
                    if (!this.idToIdx.has(name)) {
                        this.stats.set(name, nextStats[k]);
                        continue;
                    }
                    const cur = this.stats.get(name);
                    if (sameStat(cur, nextStats[k])) continue;
                    this.stats.set(name, nextStats[k]);
                    filled += 1;
                    if (!statsUnknown) { upsert.push(name); statChanged += 1; }
                }
                await yieldNow();
            }
            if (upsert.length > 0 || remove.length > 0) this.applyDelta(this.dirs, { upsert, remove });
            this.lastReconcileAt = new Date().toISOString();
            this.lastReconcile = { added, updated: statChanged, removed: remove.length, statFilled: filled, ms: Date.now() - startedAt };
            if (statsUnknown && filled > 0) {
                // 首次补齐统计：把 state 写下去（不改内容）
                this.scheduleSave();
            }
            return { added, updated: statChanged, removed: remove.length, statFilled: filled, ms: Date.now() - startedAt };
        } finally {
            this._reconciling = false;
        }
    }

    _scheduleReconcile(delayMs) {
        const first = setTimeout(() => {
            this.reconcile().catch((error) => this.log(`[v4-index] 核对失败：${String(error?.message ?? error)}`));
        }, delayMs);
        first.unref?.();
        this._timers.push(first);
        const interval = setInterval(() => {
            this.reconcile().catch((error) => this.log(`[v4-index] 核对失败：${String(error?.message ?? error)}`));
        }, this.reconcileIntervalMs);
        interval.unref?.();
        this._timers.push(interval);
    }

    // ———————————————————————— gram 后台构建 ————————————————————————

    _startGramsBuild() {
        if (!this.autoGrams) return;
        const epoch = this._gramsEpoch;
        const haystacks = this.hayFull.slice();
        this.gramsReady = false;
        const build = async () => {
            const grams = new GramIndex();
            await grams.buildFromAsync(haystacks, { chunkSize: 1500 });
            if (epoch !== this._gramsEpoch) {
                // 构建期间发生过增量 → 重建一次（概率极低）
                this._startGramsBuild();
                return;
            }
            this.grams = grams;
            this.gramsReady = true;
            this.log(`[v4-index] gram 倒排就绪：${grams.map.size} 个 2-gram，${haystacks.length} 篇`);
        };
        build().catch((error) => this.log(`[v4-index] gram 构建失败：${String(error?.message ?? error)}`));
    }

    // ———————————————————————— 快照落盘 ————————————————————————

    scheduleSave() {
        if (this._saveTimer) return;
        this._saveTimer = setTimeout(() => {
            this._saveTimer = null;
            try {
                this._writeSnapshotNow();
            } catch (error) {
                this.log(`[v4-index] 快照写入失败：${String(error?.message ?? error)}`);
            }
        }, this.saveThrottleMs);
        this._saveTimer.unref?.();
    }

    _writeSnapshotNow() {
        const items = this._itemsView();
        if (items.length === 0 && this.size === 0) {
            // 空索引不覆盖磁盘上的旧快照
            const prev = (() => {
                try { return v3Indexer().readIndex(this.dirs); } catch { return null; }
            })();
            if (prev && prev.items.length > 0) {
                this.log('[v4-index] 跳过写快照：内存为空而磁盘快照非空');
                return { ok: false, skipped: 'empty-overwrite-guard' };
            }
        }
        if (!this.shape) this.shape = this._shapeFromV3();
        const state = {
            bankRoot: this.bankDir,
            seq: this.seq,
            builtAt: this.builtAt ?? new Date().toISOString(),
            reconciledAt: this.lastReconcileAt ?? null,
            stats: Object.fromEntries(this.stats)
        };
        const result = writeSnapshot({
            dirs: this.dirs,
            stateDir: this.stateDir,
            items,
            broken: this.brokenList(),
            seq: this.seq,
            shape: this.shape,
            toCsv: v3Indexer().toCsv,
            state
        });
        this.lastSave = { at: new Date().toISOString(), ok: Boolean(result.ok), bytes: result.bytes ?? 0, skipped: result.skipped ?? null, error: result.error ?? null };
        if (!result.ok && !result.skipped) this.log(`[v4-index] 快照写入失败：${result.error}`);
        return result;
    }

    // ———————————————————————— 观测 ————————————————————————

    status() {
        const memory = process.memoryUsage();
        return {
            rssMB: Math.round(memory.rss / 1048576),
            heapUsedMB: Math.round(memory.heapUsed / 1048576),
            ready: this.ready,
            building: this.building,
            rebuilding: this.rebuilding,
            gramsReady: this.gramsReady,
            count: this.size,
            seq: this.seq,
            broken: this.brokenById.size,
            buckets: this.buckets.size,
            grams: this.grams ? this.grams.map.size : 0,
            bankDir: this.bankDir,
            stateFile: stateFileOf(this.stateDir),
            builtAt: this.builtAt,
            lastReconcileAt: this.lastReconcileAt,
            lastReconcile: this.lastReconcile,
            lastSave: this.lastSave,
            reconcile: { delayMs: this.reconcileDelayMs, intervalMs: this.reconcileIntervalMs }
        };
    }
}

/** 装配：建 store、尝试启动、挂钩子；返回 store（未就绪也返回，供 status 查询）。 */
export function createIndexStore({ dirs, stateDir, log, ...rest }) {
    const store = new IndexStore({ dirs, stateDir, log, ...rest });
    store.start();
    hook.setStore(store);
    return store;
}
