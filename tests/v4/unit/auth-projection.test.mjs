import test from 'node:test';
import assert from 'node:assert/strict';

import { projectJsonText, projectQuestion, resolveAnswerVisible, stripAnswerFields } from '../../../runtime/v4/authz/projection.mjs';

const admin = { role: 'admin', status: 'active' };
const teacherOn = { role: 'teacher', status: 'active', studentAnswerAccess: true };
const teacherOff = { role: 'teacher', status: 'active', studentAnswerAccess: false };
const teacherDisabled = { role: 'teacher', status: 'disabled', studentAnswerAccess: true };
const student = { role: 'student', status: 'active' };

test('resolveAnswerVisible：三角色 × 老师开关 × 按卷覆盖', () => {
    // 管理员/教师恒可见
    assert.equal(resolveAnswerVisible({ user: admin }), true);
    assert.equal(resolveAnswerVisible({ user: teacherOff }), true);
    // 学生：无老师 / 老师禁用 → 恒不可见（即使 override=allow）
    assert.equal(resolveAnswerVisible({ user: student, teacher: null }), false);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherDisabled }, { publish: { answerOverride: 'allow' } }), false);
    // 学生：统一开关
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOff }), false);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOn }), true);
    // 按卷覆盖优先于统一开关
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOff }, { publish: { answerOverride: 'allow' } }), true);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOn }, { publish: { answerOverride: 'deny' } }), false);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOn }, { publish: { answerOverride: 'inherit' } }), true);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOff }, { publish: { answerOverride: 'inherit' } }), false);
    assert.equal(resolveAnswerVisible({ user: student, teacher: teacherOn }, { publish: {} }), true);
    // 未登录
    assert.equal(resolveAnswerVisible(null), false);
});

test('projectQuestion：不可见时删键（不是置空），不改原对象；有 excerptPublic 换摘要、缺则保守删 excerpt', () => {
    const question = { id: 'Q1', type: '计算题', answer: 'A=3 m/s^2', analysis: '由牛顿第二定律…', answerSource: 'human', excerpt: '正确的是 BCD' };
    const hidden = projectQuestion(question, false);
    assert.deepEqual(Object.keys(hidden).sort(), ['id', 'type'], '旧数据缺 excerptPublic：excerpt 一并删掉（保守）');
    assert.equal('answer' in hidden, false);
    assert.equal('analysis' in hidden, false);
    assert.equal('answerSource' in hidden, false);
    assert.equal(question.answer, 'A=3 m/s^2', '原对象不得被改');

    const visible = projectQuestion(question, true);
    assert.deepEqual(visible, question);

    // M4：带去答案摘要时，不可见换成 excerptPublic 并移除该内部字段
    const withPublic = { ...question, excerptPublic: '正确的是' };
    const hidden2 = projectQuestion(withPublic, false);
    assert.equal(hidden2.excerpt, '正确的是');
    assert.equal('excerptPublic' in hidden2, false);
    const visible2 = projectQuestion(withPublic, true);
    assert.equal(visible2.excerpt, '正确的是 BCD');
    assert.equal('excerptPublic' in visible2, false);
});

test('stripAnswerFields：递归剥离嵌套答案字段，不误伤其他键', () => {
    const payload = {
        ok: true,
        items: [
            { id: 'Q1', answer: 'a', analysis: 'b', answerSource: 'human', knowledge: [{ id: 'K1', name: '牛顿' }] },
            { id: 'Q2', excerpt: '无答案字段' }
        ],
        facets: { tags: [{ value: '力学', count: 2 }] },
        texts: { Q1: { tex: '题干' } }
    };
    const stripped = stripAnswerFields(payload);
    assert.equal('answer' in stripped.items[0], false);
    assert.equal('analysis' in stripped.items[0], false);
    assert.equal('answerSource' in stripped.items[0], false);
    assert.equal(stripped.items[0].knowledge[0].name, '牛顿');
    assert.equal(stripped.items[1].excerpt, '无答案字段');
    assert.equal(stripped.facets.tags[0].value, '力学');
    assert.equal(payload.items[0].answer, 'a', '原对象不变');

    // 无答案字段时原引用返回（零拷贝）
    const clean = { ok: true, items: [{ id: 'Q3' }] };
    assert.equal(stripAnswerFields(clean), clean);
});

test('projectJsonText：学生 JSON 串剥答案；非法 JSON 原样返回', () => {
    const text = JSON.stringify({ ok: true, items: [{ id: 'Q1', answer: 'x', analysis: 'y' }] });
    const projected = JSON.parse(projectJsonText(text, false));
    assert.equal('answer' in projected.items[0], false);
    assert.equal('analysis' in projected.items[0], false);
    assert.equal(projectJsonText('not-json', false), 'not-json');
    assert.equal(projectJsonText(text, true), text);
});
