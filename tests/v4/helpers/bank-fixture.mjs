/**
 * 测试用最小题库夹具：在临时目录写 meta.yml + q.tex，并建 IndexStore（不装 hook，便于与 v3 原逻辑对照）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { IndexStore } from '../../../runtime/v4/index/store.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const v3 = {
    indexer: require(path.join(ROOT, 'runtime/v1/lib/host/indexer.cjs')),
    build: require(path.join(ROOT, 'runtime/v1/lib/host/build.cjs')),
    paths: require(path.join(ROOT, 'runtime/v1/lib/host/paths.cjs')),
    yaml: require(path.join(ROOT, 'runtime/v1/lib/host/yaml.cjs')),
    deleteItems: require(path.join(ROOT, 'runtime/v1/lib/host/delete-items.cjs'))
};

/** 造一个最小 meta.yml 文本（与真实文件同格式，能过 v3 parseMeta）。 */
export function metaText(item) {
    const list = (arr) => JSON.stringify(arr ?? []);
    const kp = (arr) => `[${(arr ?? []).map((entry) => `{library: ${entry.library ?? ''}, id: ${entry.id}, name: ${entry.name}, path: ${JSON.stringify(entry.path ?? [])}}`).join(', ')}]`;
    return [
        `id: ${item.id}`,
        `board: ${item.board ?? '高中物理'}`,
        `type: ${item.type ?? '计算题'}`,
        `track: ${item.track ?? '高考'}`,
        `stage: ${item.stage ?? '一轮'}`,
        `difficulty: ${item.difficulty === null || item.difficulty === undefined ? 'null' : item.difficulty}`,
        `kind: ${item.kind ?? '理论'}`,
        `tags: ${list(item.tags)}`,
        `knowledge: ${kp(item.knowledge)}`,
        `catalog: ${kp(item.catalog)}`,
        `source: ${item.source ?? ''}`,
        `origin: ${JSON.stringify(item.origin ?? {})}`,
        `answer: '${(item.answer ?? '').replace(/'/g, "''")}'`,
        `analysis: '${(item.analysis ?? '').replace(/'/g, "''")}'`,
        `answerSource: ${item.answerSource ?? ''}`,
        `figs: ${list(item.figs)}`,
        `assets: ${list(item.assets)}`,
        `review: ${item.review ?? '已复核'}`,
        `reviewNote: ''`,
        `created: '${item.created ?? '2027-01-01T00:00:00.000Z'}'`,
        `updated: '${item.updated ?? item.created ?? '2027-01-01T00:00:00.000Z'}'`,
        `fingerprint: ${item.fingerprint ?? ''}`
    ].join('\n');
}

/** 写一个题目目录。 */
export function writeQuestion(bankRoot, item) {
    const dir = path.join(bankRoot, 'bank', item.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.yml'), `${metaText(item)}\n`, 'utf8');
    const tex = item.tex ?? `\\begin{djyproblem}\n${item.stem ?? '题干占位'}。\n\\end{djyproblem}\n`;
    fs.writeFileSync(path.join(dir, 'q.tex'), tex, 'utf8');
    return dir;
}

/** 造一套覆盖各筛选维度的样例题目（10 题）。 */
export function sampleItems() {
    const base = { created: '2027-01-01T00:00:00.000Z' };
    return [
        { ...base, id: 'TST-2027-0001', type: '选择题', track: '高考', stage: '一轮', difficulty: 2, tags: ['力学', '基础'], knowledge: [{ library: 'gaokao', id: 'G1.1', name: '匀变速直线运动', path: ['直线运动'] }], catalog: [{ id: 'C01', name: '运动的描述', path: ['必修一'] }], source: '汇编一', answer: 'B', review: '已复核', fingerprint: 'fp-0001', stem: '一物体做匀加速直线运动，加速度为 2 m/s²，求 3 s 内位移', created: '2027-01-05T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0002', type: '计算题', track: '高考', stage: '一轮', difficulty: 3, tags: ['力学', '牛顿定律'], knowledge: [{ library: 'gaokao', id: 'G2.1', name: '牛顿第二定律', path: ['牛顿运动定律'] }], catalog: [{ id: 'C02', name: '相互作用', path: ['必修一'] }], source: '汇编一', answer: 'a=3 m/s^2', analysis: '由牛顿第二定律得', review: '已复核', fingerprint: 'fp-0002', stem: '质量为 2 kg 的物体受水平拉力 6 N，地面摩擦因数 0.1，求加速度', created: '2027-01-06T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0003', type: '选择题', track: '竞赛', stage: '预赛', difficulty: 4, tags: ['电磁学'], knowledge: [{ library: 'competition', id: 'C18.1', name: '光的五种偏振态', path: ['光学'] }], catalog: [{ id: 'C03', name: '电磁感应', path: ['选修'] }], source: '竞赛题', answer: 'AC', review: '待核对', fingerprint: 'fp-0003', stem: '关于电磁感应现象，下列说法正确的是', created: '2027-01-07T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0004', type: '实验题', track: '高考', stage: '二轮', difficulty: 2, tags: [], knowledge: [], catalog: [], source: '模拟卷', answer: '', answerSource: '', review: '已复核', fingerprint: 'fp-0004', stem: '用打点计时器测加速度，电源频率 50 Hz', created: '2027-01-08T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0005', type: '计算题', track: '竞赛', stage: '复赛', difficulty: 5, tags: ['电磁学', '综合'], knowledge: [{ library: 'competition', id: 'C18.2', name: '双折射', path: ['光学'] }], catalog: [{ id: 'C03', name: '电磁感应', path: ['选修'] }], source: '竞赛题', answer: '见解析', analysis: '利用洛伦兹力', review: '已复核', fingerprint: 'fp-0005', stem: '带电粒子在匀强磁场中做圆周运动，求半径与周期', created: '2027-01-09T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0006', type: '计算题', track: '高考', stage: '二轮', difficulty: 3, tags: ['热学'], knowledge: [{ library: 'gaokao', id: 'G9.1', name: '理想气体状态方程', path: ['热学'] }], catalog: [], source: '汇编二', answer: 'T2=450K', review: '已复核', fingerprint: 'fp-0006', stem: '一定质量理想气体等压膨胀，温度由 300 K 升至', created: '2027-01-10T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0007', type: '选择题', track: '高考', stage: '一轮', difficulty: null, tags: ['力学', '基础'], knowledge: [{ library: 'gaokao', id: 'G1.2', name: '自由落体', path: ['直线运动'] }], catalog: [{ id: 'C01', name: '运动的描述', path: ['必修一'] }], source: '汇编一', answer: 'D', review: '待订正', fingerprint: 'fp-0007', stem: '自由落体运动的特点', created: '2027-01-11T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0008', type: '计算题', track: '高考', stage: '一轮', difficulty: 4, tags: ['光学'], knowledge: [{ library: 'gaokao', id: 'G11.1', name: '光的折射', path: ['光学'] }], catalog: [], source: '汇编二', answer: 'n=1.5', review: '', answerSource: 'ai', fingerprint: 'fp-0008', stem: '光从空气射入水中，入射角 45 度', created: '2027-01-12T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0009', type: '选择题', track: '竞赛', stage: '决赛', difficulty: 5, tags: [], knowledge: [{ library: 'competition', id: 'C18.1', name: '光的五种偏振态', path: ['光学'] }], catalog: [], source: '', answer: 'BC', answerSource: 'human', review: '已复核', fingerprint: 'fp-0009', stem: '偏振片与马吕斯定律', created: '2027-01-13T00:00:00.000Z' },
        { ...base, id: 'TST-2027-0010', type: '计算题', track: '高考', stage: '二轮', difficulty: 3, tags: ['力学', '综合'], knowledge: [{ library: 'gaokao', id: 'G3.1', name: '功和能', path: ['机械能'] }], catalog: [{ id: 'C02', name: '相互作用', path: ['必修一'] }], source: '汇编三', answer: 'W=20 J', review: '已复核', fingerprint: 'fp-0010', stem: '物体在斜面上下滑，求重力做的功与动能定理', created: '2027-01-14T00:00:00.000Z' }
    ];
}

/** 让 v3 原逻辑从磁盘重扫（删掉可能落后于内存的 index.json，避免读到 5s 节流窗口内的旧快照）。 */
export function freshV3List(bank, filters) {
    try { fs.rmSync(bank.dirs.indexJson, { force: true }); } catch { /* ignore */ }
    return v3.build.listItems(bank.dirs, filters);
}

export function makeBank(items = sampleItems()) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-bank-'));
    for (const item of items) writeQuestion(root, item);
    const dirs = v3.paths.layout(root);
    return { root, dirs, stateDir: path.join(root, '.v4'), items };
}

export async function waitFor(predicate, timeoutMs = 20000, intervalMs = 20) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (predicate()) return true;
        if (Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
}

export async function readyStore(bank, options = {}) {
    const store = new IndexStore({ dirs: bank.dirs, stateDir: bank.stateDir, autoTimers: false, ...options });
    store.start();
    if (!store.ready) {
        const ok = await waitFor(() => store.ready, 20000);
        if (!ok) throw new Error('store 未就绪（超时）');
    }
    if ((options.autoGrams ?? true) !== false) {
        const ok = await waitFor(() => store.gramsReady, 30000);
        if (!ok) throw new Error('grams 未就绪（超时）');
    }
    return store;
}
