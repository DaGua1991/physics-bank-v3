import test from 'node:test';
import assert from 'node:assert/strict';

import { GramIndex, buildHaystack } from '../../../runtime/v4/index/text-index.mjs';

function brute(haystacks, q) {
    const out = new Set();
    for (let i = 0; i < haystacks.length; i += 1) if (haystacks[i].includes(q)) out.add(i);
    return out;
}

const STRINGS = [
    '电磁感应现象中穿过闭合回路的磁通量发生变化时回路中产生感应电流',
    '带电粒子在匀强磁场中做匀速圆周运动，洛伦兹力提供向心力',
    '匀变速直线运动中位移与时间的关系及其应用',
    '光的偏振现象说明光是横波；马吕斯定律 I=I0cos²θ',
    '理想气体状态方程 pV/T = C 与热力学第一定律',
    'a b c abc 123 456 2027 电磁 感应',
    '斜面模型：物块在斜面上受力分析，重力沿斜面分力',
    '关于电磁波的产生与传播：变化的电场与磁场交替激发',
    ''
];

test('gram 倒排候选集与朴素 includes 检索完全等价（多组 q）', () => {
    const haystacks = STRINGS.map((s) => s.toLowerCase());
    const grams = new GramIndex().buildFrom(haystacks);
    const queries = ['电磁', '电磁感应', '感应电流', '磁场', '洛伦兹力', '匀变速', '匀速圆周', '偏振', 'θ', 'cos²θ', '2027', 'abc', '123', 'a b', ' pV/T ', '斜面', '电场', '热力学第一定律', '不存在的词', 'zzz', '电', ''];
    for (const raw of queries) {
        const q = raw.toLowerCase();
        if (q.length < 2) {
            assert.equal(grams.candidates(q), null, `过短查询（${raw}）应返回 null 交给全表扫描`);
            continue;
        }
        const cand = grams.candidates(q);
        assert.ok(cand !== null, `查询（${raw}）应可使用倒排`);
        const expect = brute(haystacks, q);
        const actual = new Set(cand.filter((idx) => haystacks[idx].includes(q)));
        assert.deepEqual([...actual].sort((a, b) => a - b), [...expect].sort((a, b) => a - b), `查询不一致：${raw}`);
    }
});

test('addDoc / removeDoc 后候选集仍与 include 等价', () => {
    const haystacks = STRINGS.map((s) => s.toLowerCase());
    const grams = new GramIndex().buildFrom(haystacks);
    const addedIdx = haystacks.length;
    const added = '新增文档：关于楞次定律与感应电流方向判断';
    haystacks.push(added.toLowerCase());
    grams.addDoc(addedIdx, added.toLowerCase());

    for (const q of ['楞次定律', '感应电流', '电磁感应']) {
        const expect = brute(haystacks, q);
        const actual = new Set(grams.candidates(q).filter((idx) => haystacks[idx].includes(q)));
        assert.deepEqual([...actual].sort((a, b) => a - b), [...expect].sort((a, b) => a - b), `addDoc 后（${q}）`);
    }
    grams.removeDoc(addedIdx, added.toLowerCase());
    haystacks.pop();
    for (const q of ['楞次定律', '电磁感应']) {
        const expect = brute(haystacks, q);
        const cand = grams.candidates(q);
        const actual = new Set(cand.filter((idx) => haystacks[idx].includes(q)));
        assert.deepEqual([...actual].sort((a, b) => a - b), [...expect].sort((a, b) => a - b), `removeDoc 后（${q}）`);
    }
});

test('buildFromAsync 与 buildFrom 生成相同的倒排', async () => {
    const haystacks = STRINGS.map((s) => s.toLowerCase());
    const a = new GramIndex().buildFrom(haystacks);
    const b = new GramIndex();
    await b.buildFromAsync(haystacks, { chunkSize: 2 });
    assert.equal(a.map.size, b.map.size);
    for (const [key, arr] of a.map) {
        assert.deepEqual([...b.map.get(key)], [...arr]);
    }
});

test('buildHaystack：与 v3 一致含 answer；publicOnly 去掉 answer', () => {
    const item = {
        id: 'T-1', source: '汇编', board: '高中物理', type: '计算题', excerpt: '题干摘要',
        track: '高考', stage: '一轮', kind: '理论', answer: '关键答案串', difficulty: 3,
        origin: { year: 2026, area: '河北' }, tags: ['力学'], knowledge: [{ name: '牛顿定律' }], catalog: [{ name: '必修一', path: ['第一章'] }]
    };
    const full = buildHaystack(item);
    const pub = buildHaystack(item, { publicOnly: true });
    assert.ok(full.includes('关键答案串'));
    assert.ok(!pub.includes('关键答案串'));
    assert.ok(pub.includes('难度3'));
    assert.ok(full.includes('2026') && full.includes('河北'));
    assert.ok(full.includes('牛顿定律') && full.includes('第一章'));
});
