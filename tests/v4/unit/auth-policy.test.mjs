import test from 'node:test';
import assert from 'node:assert/strict';

import { CAPABILITIES, ROLE_CAPABILITIES, capabilitiesOf, hasCapability } from '../../../runtime/v4/authz/capabilities.mjs';
import { isAllowedAssetForNonAdmin, isPublicRequest, matchPolicy } from '../../../runtime/v4/authz/policy.mjs';

const EXPECTED = {
    admin: ['question.read', 'question.answer', 'question.write', 'question.delete', 'import.use', 'import.commit', 'taxonomy.manage', 'favorite.manage', 'cart.use', 'submission.review', 'correction.create', 'correction.read', 'correction.handle', 'paper.write', 'paper.publish', 'export.create', 'user.manage', 'teacher.settings', 'audit.read'],
    teacher: ['question.read', 'question.answer', 'import.use', 'favorite.manage', 'cart.use', 'submission.create', 'correction.create', 'correction.read', 'paper.write', 'paper.publish', 'export.create', 'teacher.settings'],
    student: ['question.read', 'favorite.manage', 'correction.create', 'correction.read', 'paper.my', 'export.create']
};

test('能力矩阵 21×3 与 §5.4 逐格一致', () => {
    assert.equal(CAPABILITIES.length, 21);
    for (const role of ['admin', 'teacher', 'student']) {
        assert.deepEqual([...ROLE_CAPABILITIES[role]].sort(), [...EXPECTED[role]].sort(), role);
    }
    // 每个能力至少一个角色拥有
    for (const cap of CAPABILITIES) {
        assert.ok(['admin', 'teacher', 'student'].some((role) => hasCapability(role, cap)), `无人拥有的能力：${cap}`);
    }
    assert.equal(hasCapability('admin', 'submission.create'), false);
    assert.equal(hasCapability('teacher', 'user.manage'), false);
    assert.equal(hasCapability('student', 'question.answer'), false);
    assert.equal(hasCapability('student', 'cart.use'), false);
    assert.equal(hasCapability('student', 'paper.publish'), false);
    assert.deepEqual(capabilitiesOf('student').sort(), [...EXPECTED.student].sort());
});

test('公开路径判定：静态壳与登录/健康检查放行，数据接口不放行', () => {
    assert.equal(isPublicRequest('GET', '/physics-bank-v2/'), true);
    assert.equal(isPublicRequest('GET', '/physics-bank-v2/index.html'), true);
    assert.equal(isPublicRequest('GET', '/physics-bank-v2/assets/app.js'), true);
    assert.equal(isPublicRequest('GET', '/physics-bank-v2/vendor/x.woff2'), true);
    assert.equal(isPublicRequest('GET', '/physics-bank-v4/health'), true);
    assert.equal(isPublicRequest('GET', '/physics-bank-v4/assets/v4-auth.js'), true);
    assert.equal(isPublicRequest('POST', '/physics-bank-v4/auth/login'), true);
    assert.equal(isPublicRequest('POST', '/physics-bank-v4/auth/login/', false), false);
    assert.equal(isPublicRequest('GET', '/physics-bank/items'), false);
    assert.equal(isPublicRequest('POST', '/physics-bank-v2/features'), false);
    assert.equal(isPublicRequest('POST', '/physics-bank-v4/auth/logout'), false);
    assert.equal(isPublicRequest('GET', '/healthz'), true);
});

test('守护表：v1 读接口三角色 + project 标记', () => {
    const items = matchPolicy('GET', '/physics-bank/items');
    assert.deepEqual(items.roles, ['admin', 'teacher', 'student']);
    assert.equal(items.project, true);
    const texts = matchPolicy('POST', '/physics-bank/item-texts');
    assert.deepEqual(texts.roles, ['admin', 'teacher', 'student']);
    assert.equal(texts.project, true);
    assert.deepEqual(matchPolicy('GET', '/physics-bank/asset').roles, ['admin', 'teacher', 'student']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank/catalog').roles, ['admin', 'teacher', 'student']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank/config').roles, ['admin', 'teacher']);
});

test('守护表：v1 写接口/入库仅 admin，教师入库给 hint', () => {
    for (const path of ['/physics-bank/commit', '/physics-bank/staging/item/confirm', '/physics-bank/tex/auto-import']) {
        const rule = matchPolicy('POST', path);
        assert.deepEqual(rule.roles, ['admin'], path);
        assert.ok(rule.hint && rule.hint.includes('/physics-bank-v4/submissions'), `${path} 应给教师投稿提示`);
    }
    for (const path of ['/physics-bank/items/update', '/physics-bank/items/delete', '/physics-bank/items/rebuild', '/physics-bank/catalog/save', '/physics-bank/knowledge/save', '/physics-bank/trash/restore', '/physics-bank/items/figure']) {
        const rule = matchPolicy('POST', path);
        assert.deepEqual(rule.roles, ['admin'], path);
    }
    assert.deepEqual(matchPolicy('GET', '/physics-bank/trash').roles, ['admin']);
    // M4：教师导出（v3 原生 build → storage 下载）放开给 AT
    assert.deepEqual(matchPolicy('POST', '/physics-bank/build').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v2/storage/files/download').roles, ['admin', 'teacher']);
});

test('守护表：M8 收紧——导入/草稿/暂存/加工仅 admin；组卷/预览/试题栏/导出仍 AT', () => {
    // 收紧为仅 admin（教师走投稿 /physics-bank-v4/submissions）
    for (const [method, path] of [
        ['POST', '/physics-bank/draft/save'], ['GET', '/physics-bank/draft'], ['POST', '/physics-bank/tex-scan'],
        ['POST', '/physics-bank/staging/item'], ['POST', '/physics-bank/polish'], ['POST', '/physics-bank/report'],
        ['POST', '/physics-bank/layout/test'], ['POST', '/physics-bank-v2/intake/recognize']
    ]) {
        assert.deepEqual(matchPolicy(method, path).roles, ['admin'], `M8 仅 admin：${method} ${path}`);
    }
    const commit = matchPolicy('POST', '/physics-bank-v2/intake/commit');
    assert.deepEqual(commit.roles, ['admin']);
    assert.ok(commit.hint);
    // 组卷/浏览/导出链路保留 AT
    for (const [method, path] of [
        ['POST', '/physics-bank/selection/resolve'], ['POST', '/physics-bank/similar'], ['POST', '/physics-bank/preview'],
        ['GET', '/physics-bank-v2/jobs'], ['POST', '/physics-bank/build'], ['GET', '/physics-bank-v2/selection/resolve']
    ]) {
        assert.deepEqual(matchPolicy(method, path).roles, ['admin', 'teacher'], `保留 AT：${method} ${path}`);
    }
    // M4：精品卷树只读放开给全员（学生响应由投影过滤为可见已发布卷）；写仍 AT（空间归属由 space-scope 守卫）
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v2/papers/tree').roles, ['admin', 'teacher', 'student']);
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v2/papers/tree').roles, ['admin', 'teacher']);
    // M8：试卷收藏 / 我的空间
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/me/paper-favorites').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('PUT', '/physics-bank-v4/me/paper-favorites/P1').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/me/space').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/me/favorites').roles, ['admin', 'teacher', 'student']);
});

test('守护表：purge 对所有人禁用（含 admin）；v4 运行期切根被拒绝', () => {
    const purge = matchPolicy('POST', '/physics-bank/trash/purge');
    assert.deepEqual(purge.roles, []);
    assert.equal(purge.code, 'PURGE_DISABLED');
    const settingsWrite = matchPolicy('POST', '/physics-bank-v2/settings');
    assert.deepEqual(settingsWrite.roles, []);
    assert.equal(settingsWrite.code, 'DISABLED_IN_V4');
    const settingsRead = matchPolicy('GET', '/physics-bank-v2/settings');
    assert.deepEqual(settingsRead.roles, ['admin']);
});

test('守护表：未列路由默认仅 admin；v4/v2 其余规则', () => {
    assert.deepEqual(matchPolicy('GET', '/physics-bank/unknown-xyz').roles, ['admin']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v2/ollama/status').roles, ['admin']);
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v2/storage/snapshot').roles, ['admin']);
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v2/exams/foo').roles, ['admin']);
    assert.deepEqual(matchPolicy('GET', '/pdf2img/anything').roles, ['admin']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/index/status').roles, ['admin']);
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v4/admin/reindex').roles, ['admin']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/users').roles, ['admin']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v4/teacher/profile').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('PUT', '/physics-bank-v4/teacher/settings').roles, ['admin', 'teacher']);
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v4/auth/logout').roles, ['admin', 'teacher', 'student']);
    assert.equal(matchPolicy('GET', '/physics-bank-v2/features').roles.length, 3);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v2/items').roles, ['admin', 'teacher', 'student']);
});

test('M10：TikZ 渲染放开全员；asset 非管理员只允许题图', () => {
    assert.deepEqual(matchPolicy('POST', '/physics-bank-v2/tikz/render').roles, ['admin', 'teacher', 'student']);
    assert.deepEqual(matchPolicy('GET', '/physics-bank-v2/tikz/0123456789abcdef0123').roles, ['admin', 'teacher', 'student']);
    assert.deepEqual(matchPolicy('HEAD', '/physics-bank-v2/tikz/0123456789abcdef0123').roles, ['admin', 'teacher', 'student']);

    // 允许：scope=bank 且 <题号>/fig/<图片>
    assert.equal(isAllowedAssetForNonAdmin('bank', 'PHY-2026-4707/fig/q1.png'), true);
    assert.equal(isAllowedAssetForNonAdmin('bank', 'PHY-2026-4707/fig/q1.JPG'), true);
    assert.equal(isAllowedAssetForNonAdmin('bank', 'PHY-2026-4707/fig/q1.jpeg'), true);
    // 拒绝：源文件 / 非 bank scope / 其它目录 / 多重路径 / 扩展名伪装
    for (const [scope, rel] of [
        ['bank', 'PHY-2026-4707/q.tex'],
        ['bank', 'PHY-2026-4707/meta.yml'],
        ['bank', 'PHY-2026-4707/fig/q1.png.txt'],
        ['bank', 'PHY-2026-4707/fig/sub/q1.png'],
        ['bank', 'PHY-2026-4707/fig/../q.tex'],
        ['bank', '../etc/passwd'],
        ['bank', '/PHY-2026-4707/fig/q1.png'],
        ['drafts', 'PHY-2026-4707/fig/q1.png'],
        ['staging', 'PHY-2026-4707/fig/q1.png'],
        ['preview', 'PHY-2026-4707/fig/q1.png'],
        ['', 'PHY-2026-4707/fig/q1.png'],
        ['bank', '']
    ]) {
        assert.equal(isAllowedAssetForNonAdmin(scope, rel), false, `${scope}|${rel}`);
    }
});
