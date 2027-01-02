/** M9 契约测试（静态断言，无浏览器）：关键复用钩子/角色裁剪/答案显隐规则确实写在资源里。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('M9 UI 契约：v3 渲染复用钩子 / 岗位门控 / 角色裁剪 / 答案显隐', () => {
    const app = read('runtime/v2/public/assets/app.js');
    const reviewCard = read('runtime/v2/public/assets/review-card.js');
    const css = read('runtime/v4/public/assets/v4.css');
    const me = read('runtime/v4/public/assets/v4-me.js');
    const papers = read('runtime/v4/public/assets/v4-papers.js');
    const ui = read('runtime/v4/public/assets/v4-ui.js');

    // v3 钩子（CR-21）
    for (const needle of ['window.__pbV3Papers', 'paperCardHtml', 'paperBookHtml', 'ensureNodes', 'mountCardList', 'loadTexts', 'pb3LoadTexts', 'pb4IsAdmin', 'pb4IsStudent']) {
        assert.ok(app.includes(needle), `app.js 应包含 ${needle}`);
    }
    assert.ok(reviewCard.includes('__PB4_GATE__') && reviewCard.includes("role === 'admin'"), 'review-card.js 应只对管理员启动');
    assert.ok(app.includes("loadBank();\n      void loadFilterTrees();") || (app.includes('if (!pb4IsStudent()) {') && app.includes('loadFilterTrees();')), 'app.js 学生不预加载题库');

    // 角色裁剪（v4.css）
    assert.ok(css.includes('html[data-pb4-role="teacher"] .topbar-nav [data-space="manage"]'), '教师隐藏入库入口');
    assert.ok(css.includes('html[data-pb4-role="teacher"] .stat-card--review'), '教师隐藏题目核对卡');
    assert.ok(css.includes('html[data-pb4-role="student"]:not([data-pb4-answer="on"]) .pg-answers'), '学生答案开关默认隐藏，仅 on 时显示');
    assert.equal(css.includes('html[data-pb4-role="student"][data-pb4-answer="off"] .pg-answers'), false, '旧的 off-only 隐藏规则应已移除');

    // v4 前端复用
    assert.ok(me.includes('PB3.mountCardList('), '收藏页题卡应走 v3 mountCardList');
    assert.ok(me.includes('UI.pgCard('), '收藏页试卷卡应走 v3 .pg-card 壳');
    assert.ok(papers.includes('syncStudentAnswerContext'), '学生答案上下文同步函数存在');
    assert.ok(papers.includes('UI.pgCard('), '学生我的试卷/发布管理应走 v3 .pg-card 壳');
    assert.ok(ui.includes('function pgCard(') && ui.includes('__pbV3Papers'), 'v4-ui 提供 pgCard 复用壳');
    // 学生 #/bank 重定向
    assert.ok(ui.includes("hash === '#/bank'"), '学生访问 #/bank 重定向回首页');

    // 旧的自绘卡片不再用于收藏/学生我的试卷（v4-me 里不再有 .v4-fav-paper / .v4-student-paper 组装）
    assert.equal(me.includes("class: 'v4-card v4-fav-paper'"), false, '旧 .v4-fav-paper 自绘卡已移除');
    assert.equal(papers.includes("'v4-card v4-student-paper'"), false, '旧 .v4-student-paper 自绘卡已移除');
});
