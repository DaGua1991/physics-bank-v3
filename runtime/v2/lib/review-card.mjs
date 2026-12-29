/**
 * 首页「题目核对」卡片：只读接口（进度 + 随机抽题 + 当前批次校验）。
 *
 * 复核状态复用 `meta.yml` 的 `review` 字段（写入走 v1 的 /physics-bank/items/update）：
 *   - 本轮开始时在状态目录写一个 `startedAt` 基线（<状态目录>/review-card.json）。
 *   - 「已核对」= `review === '已复核'` 且 `updated >= startedAt`：
 *     这样旧库里已有的「已复核」会被忽略（仍可抽到、需重新核对），
 *     本轮保存过（review=已复核、updated 刷新）之后，无论之后是否在别处被编辑，
 *     只要 review 仍是「已复核」就不再抽取。
 *   - 题库为空 / 全部核对完成时返回相应状态，不报错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import configStore from '../../config-store.cjs';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonBody, errorStatus } from './http-body.mjs';

const PREFIX = '/physics-bank-v2/review-card';
const MAX_BODY = 64 * 1024;
const DEFAULT_COUNT = 5;
const MAX_COUNT = 20;
const REVIEWED = '已复核';

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}

function stateFile() {
    return path.join(configStore.stateDir(), 'review-card.json');
}

function readStartedAt() {
    try {
        const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
        if (raw && typeof raw.startedAt === 'string' && Number.isFinite(Date.parse(raw.startedAt))) return raw.startedAt;
    } catch { /* 首次或文件损坏时重新建立基线 */ }
    return null;
}

/** 首次调用时落盘本轮基线，此后固定不变。 */
function ensureStartedAt() {
    const existing = readStartedAt();
    if (existing) return existing;
    const startedAt = new Date().toISOString();
    try {
        const file = stateFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(temp, `${JSON.stringify({ version: 1, startedAt }, null, 2)}\n`, 'utf8');
        fs.renameSync(temp, file);
    } catch { /* 写盘失败也先按本次基线工作，下次调用再尝试 */ }
    return startedAt;
}

const indexCache = { file: '', mtimeMs: -1, size: -1, items: [] };

function indexItems() {
    const file = path.join(activeBankRoot(), 'index.json');
    let stat;
    try { stat = fs.statSync(file); } catch { return []; }
    if (indexCache.file === file && indexCache.mtimeMs === stat.mtimeMs && indexCache.size === stat.size) return indexCache.items;
    try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        const items = Array.isArray(doc.items) ? doc.items : [];
        indexCache.file = file; indexCache.mtimeMs = stat.mtimeMs; indexCache.size = stat.size; indexCache.items = items;
        return items;
    } catch {
        return [];
    }
}

function isChecked(item, startedAtMs) {
    if (String(item?.review ?? '') !== REVIEWED) return false;
    const updated = Date.parse(String(item?.updated ?? ''));
    return Number.isFinite(updated) && updated >= startedAtMs;
}

function summarize(items, startedAtMs) {
    const total = items.length;
    let checked = 0;
    for (const item of items) if (isChecked(item, startedAtMs)) checked += 1;
    const unchecked = total - checked;
    const complete = total > 0 && unchecked === 0;
    const percent = total === 0 ? 0 : (complete ? 100 : Math.floor((checked / total) * 1000) / 10);
    return { total, checked, unchecked, percent, complete, empty: total === 0 };
}

function brief(item) {
    return { id: String(item?.id ?? ''), type: String(item?.type ?? '') };
}

function sample(list, count) {
    const pool = list.slice();
    const take = Math.min(count, pool.length);
    for (let i = 0; i < take; i += 1) {
        const j = i + randomInt(pool.length - i);
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, take);
}

function snapshot() {
    const startedAt = ensureStartedAt();
    const startedAtMs = Date.parse(startedAt);
    const items = indexItems();
    return { startedAt, startedAtMs, items, summary: summarize(items, startedAtMs) };
}

function draw(payload) {
    const countRaw = Math.floor(Number(payload?.count ?? DEFAULT_COUNT));
    const count = Number.isFinite(countRaw) ? Math.max(1, Math.min(MAX_COUNT, countRaw)) : DEFAULT_COUNT;
    const exclude = new Set((Array.isArray(payload?.exclude) ? payload.exclude : []).map((value) => String(value)));
    const { startedAt, startedAtMs, items, summary } = snapshot();
    const unchecked = items.filter((item) => !isChecked(item, startedAtMs));
    let pool = exclude.size > 0 ? unchecked.filter((item) => !exclude.has(String(item?.id ?? ''))) : unchecked;
    // 排除当前批次后不够抽满（例如只剩 5 道）：退回整个未核对池，避免刷新后题目变少。
    if (pool.length < count && unchecked.length > pool.length) pool = unchecked;
    const picked = sample(pool, count).map(brief);
    return { ok: true, items: picked, summary, startedAt };
}

function validate(payload) {
    const { startedAt, startedAtMs, items, summary } = snapshot();
    const byId = new Map(items.map((item) => [String(item?.id ?? ''), item]));
    const ids = (Array.isArray(payload?.ids) ? payload.ids : []).slice(0, 100).map((value) => String(value));
    const kept = [];
    for (const id of ids) {
        const item = byId.get(id);
        if (!item || isChecked(item, startedAtMs)) continue;
        if (kept.some((entry) => entry.id === id)) continue;
        kept.push(brief(item));
    }
    return { ok: true, items: kept, summary, startedAt };
}

export function registerReviewCard(ctx) {
    const handler = async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        try {
            if ((rest === 'summary' || rest === 'summary/') && req.method === 'GET') {
                const { summary, startedAt } = snapshot();
                json(res, 200, { ok: true, ...summary, startedAt });
                return;
            }
            if ((rest === 'draw' || rest === 'draw/') && req.method === 'POST') {
                const payload = await readJsonBody(req, { limit: MAX_BODY });
                json(res, 200, draw(payload));
                return;
            }
            if ((rest === 'validate' || rest === 'validate/') && req.method === 'POST') {
                const payload = await readJsonBody(req, { limit: MAX_BODY });
                json(res, 200, validate(payload));
                return;
            }
            json(res, 404, { ok: false, code: 'not-found', error: '路由不存在' });
        } catch (error) {
            json(res, errorStatus(error, 400), { ok: false, code: String(error?.code ?? 'bad-request'), error: String(error?.message ?? error) });
        }
    };
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }, 'physics-bank-v2: 题目核对'), 'physics-bank-v2: 题目核对');
}
