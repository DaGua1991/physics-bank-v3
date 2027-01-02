import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createFavorites } from '../../../runtime/v4/personal/favorites.mjs';

function tmpState() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'v4-fav-'));
}

test('收藏存储：幂等、倒序、跨用户计数、落盘重读', () => {
    const stateDir = tmpState();
    try {
        let tick = 0;
        const now = () => new Date(Date.UTC(2027, 0, 2, 0, 0, tick++));
        const fav = createFavorites({ stateDir, now });

        assert.deepEqual(fav.add('U-00001', 'PHY-2026-0001'), { added: true, count: 1 });
        assert.deepEqual(fav.add('U-00001', 'PHY-2026-0001'), { added: false, count: 1 }, '重复 PUT 幂等，不重置时间');
        fav.add('U-00001', 'PHY-2026-0002');
        assert.deepEqual(fav.add('U-00002', 'PHY-2026-0001'), { added: true, count: 2 }, '另一用户计数叠加');
        assert.equal(fav.countOf('PHY-2026-0001'), 2);
        assert.equal(fav.countOf('PHY-2026-0002'), 1);

        const list = fav.list('U-00001');
        assert.deepEqual(list.map((entry) => entry.qid), ['PHY-2026-0002', 'PHY-2026-0001'], '按收藏时间倒序');
        assert.ok(list.every((entry) => typeof entry.createdAt === 'string'));

        // 落盘文件：0600 + 结构正确
        const file = path.join(stateDir, 'personal', 'U-00001', 'favorites.json');
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal(raw.items.length, 2);
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);

        // 重读（模拟重启）：计数与列表一致
        const fav2 = createFavorites({ stateDir, now });
        assert.equal(fav2.countOf('PHY-2026-0001'), 2);
        assert.equal(fav2.list('U-00001').length, 2);

        // 删除幂等
        assert.deepEqual(fav2.remove('U-00001', 'PHY-2026-0001'), { removed: true, count: 1 });
        assert.deepEqual(fav2.remove('U-00001', 'PHY-2026-0001'), { removed: false, count: 1 });

        // 非法 uid 拒绝
        assert.throws(() => fav2.list('../evil'), (error) => error.code === 'VALIDATION_FAILED');
        assert.throws(() => fav2.add('U-00001', ''), (error) => error.code === 'VALIDATION_FAILED');
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});
