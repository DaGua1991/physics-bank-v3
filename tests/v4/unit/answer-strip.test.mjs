/** M4 · 答案宏剥离（CR-17）+ 投影（excerptPublic 替换 / item-texts 剥答案）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { projectQuestion, projectJsonText, stripAnswerFields } from '../../../runtime/v4/authz/projection.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const indexer = require(path.join(ROOT, 'runtime/v1/lib/host/indexer.cjs'));

test('stripAnswerMacros：剥 \\djykh / \\djytk / \\djyda（含嵌套花括号）与 djyjiexi 环境，保留题干', () => {
    const tex = [
        '\\begin{djyproblem}',
        '如图，下列说法正确的是 \\djykh{BCD}',
        '\\djyda{（1）$14\\,\\mathrm{s}$；（2）$36\\,\\mathrm{s}$}',
        '\\begin{djyjiexi}',
        '解析：由 v=at 得 $t=14$',
        '\\end{djyjiexi}',
        '\\djytk{答案}',
        '\\end{djyproblem}'
    ].join('\n');
    const out = indexer.stripAnswerMacros(tex);
    assert.equal(out.includes('BCD'), false, '选择题答案被剥掉');
    assert.equal(out.includes('14'), false, 'djyda 嵌套参数整体剥掉');
    assert.equal(out.includes('解析'), false, '解析环境整段剥掉');
    assert.equal(out.includes('下列说法正确的是'), true, '题干保留');
    assert.equal(out.includes('djyproblem'), true, '环境本身的起止保留（不影响组件解析）');
});

test('stripAnswerMacros：未闭合的花括号保留原文（不切坏）', () => {
    const tex = '\\djyda{没有闭合的答案';
    assert.equal(indexer.stripAnswerMacros(tex), tex);
});

test('collectIndex：excerpt 会带答案文字，excerptPublic 不带（CR-17）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-cr17-'));
    const dir = path.join(root, 'bank', 'TST-2027-9001');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.yml'), [
        'id: TST-2027-9001',
        'board: 高中物理',
        'type: 选择题',
        'track: 高考',
        'stage: 一轮',
        'difficulty: 2',
        'kind: 理论',
        'tags: []',
        'knowledge: []',
        'catalog: []',
        "source: ''",
        'origin: {}',
        "answer: ''",
        "analysis: ''",
        'answerSource: human',
        'figs: []',
        'assets: []',
        'review: 已复核',
        "reviewNote: ''",
        "created: '2027-01-01T00:00:00.000Z'",
        "updated: '2027-01-01T00:00:00.000Z'",
        'fingerprint: fp-x'
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(dir, 'q.tex'), '\\begin{djyproblem}\n关于电磁感应，下列说法正确的是 \\djykh{AD}\n\\end{djyproblem}\n', 'utf8');
    const { layout } = require(path.join(ROOT, 'runtime/v1/lib/host/paths.cjs'));
    const index = indexer.collectIndex(layout(root));
    const item = index.items.find((entry) => entry.id === 'TST-2027-9001');
    assert.ok(item, '索引条目存在');
    assert.equal(item.excerpt.includes('AD'), true, '旧摘要（excerpt）会带出答案 AD');
    assert.equal(item.excerptPublic.includes('AD'), false, '去答案摘要（excerptPublic）不含答案');
    assert.equal(item.excerptPublic.includes('说法正确'), true, '去答案摘要仍保留题干文字');
    fs.rmSync(root, { recursive: true, force: true });
});

test('projectQuestion：不可见时删答案键并替换 excerpt；可见时保留答案只删 excerptPublic', () => {
    const item = { id: 'Q1', answer: 'B', analysis: '略', answerSource: 'human', excerpt: '正确的是 B', excerptPublic: '正确的是', tags: ['力学'] };
    const hidden = projectQuestion(item, false);
    assert.equal('answer' in hidden, false);
    assert.equal('analysis' in hidden, false);
    assert.equal('answerSource' in hidden, false);
    assert.equal(hidden.excerpt, '正确的是');
    assert.equal('excerptPublic' in hidden, false);
    assert.deepEqual(hidden.tags, ['力学']);

    const shown = projectQuestion(item, true);
    assert.equal(shown.answer, 'B');
    assert.equal(shown.excerpt, '正确的是 B');
    assert.equal('excerptPublic' in shown, false);

    const legacy = { id: 'Q2', answer: 'C', excerpt: '正确的是 C' };
    const legacyHidden = projectQuestion(legacy, false);
    assert.equal('excerpt' in legacyHidden, false, '旧快照缺 excerptPublic 时保守删除 excerpt');
});

test('projectJsonText：/items 响应剥答案 + 换摘要；item-texts 响应剥答案宏', () => {
    const listBody = JSON.stringify({ ok: true, total: 1, items: [{ id: 'Q1', answer: 'B', analysis: 'x', answerSource: 'human', excerpt: '正确的是 B', excerptPublic: '正确的是' }] });
    const stripped = JSON.parse(projectJsonText(listBody, false));
    assert.equal('answer' in stripped.items[0], false);
    assert.equal(stripped.items[0].excerpt, '正确的是');
    assert.equal('excerptPublic' in stripped.items[0], false);

    const textsBody = JSON.stringify({ ok: true, texts: { Q1: '题干：正确的是 \\djykh{BCD}\n\\djyda{（1）$14\\,\\mathrm{s}$}' } });
    const textsStripped = JSON.parse(projectJsonText(textsBody, false));
    assert.equal(textsStripped.texts.Q1.includes('BCD'), false);
    assert.equal(textsStripped.texts.Q1.includes('14'), false);
    assert.equal(textsStripped.texts.Q1.includes('题干：正确的是'), true);

    assert.equal(projectJsonText(listBody, true), listBody, '可见时原样返回');
});

test('stripAnswerFields：数组与嵌套对象里的答案键同样剥离', () => {
    const input = { items: [{ id: 'a', answer: '1' }, { id: 'b', nested: { answer: '2', ok: 1 } }] };
    const out = stripAnswerFields(input);
    assert.equal('answer' in out.items[0], false);
    assert.equal('answer' in out.items[1].nested, false);
    assert.equal(out.items[1].nested.ok, 1);
});
