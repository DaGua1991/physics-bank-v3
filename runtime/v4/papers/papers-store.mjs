/**
 * papers.json 共享存储（M8 · W0）：把 M4 publish-store 里的读/写/互斥抽出来，
 * 供 publish-store 与 space-store 共用，保证进程内对 `工具箱/试卷/papers.json` 的写串行。
 *
 * 原则（与 M4 相同）：
 *   - 读写 v3 原生结构（paperTree.nodes），不新建库、不搬文件；v3 未知字段原样保留。
 *   - 写前 .bak、原子写（tmp→rename）、写后 JSON 复验；复验失败从 .bak 还原。
 */
import fs from 'node:fs';
import path from 'node:path';

import { createMutex } from '../http/mutex.mjs';
import { writeAtomicJson } from '../util/atomic.mjs';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function defaultMakeError(status, code, message) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
}

export function createPapersStore({ dataRoot, log = () => {}, makeError = defaultMakeError }) {
    const file = path.join(dataRoot, '工具箱', '试卷', 'papers.json');
    const mutex = createMutex();

    function emptyStore() {
        return { version: 1, paperTree: { nodes: [] }, sourceGroups: {} };
    }

    /** 读取 papers.json：文件不存在 → 空库；损坏 → 抛错（写操作绝不覆盖坏文件）。 */
    function readStoreStrict() {
        if (!fs.existsSync(file)) return emptyStore();
        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (error) {
            throw makeError(500, 'PUBLISH_STORE_BROKEN', `papers.json 解析失败，已停止写入：${String(error?.message ?? error)}`);
        }
        if (!isPlainObject(parsed) || !isPlainObject(parsed.paperTree) || !Array.isArray(parsed.paperTree.nodes)) {
            throw makeError(500, 'PUBLISH_STORE_BROKEN', 'papers.json 结构异常（缺少 paperTree.nodes），已停止写入');
        }
        return parsed;
    }

    /** 只读容错版：读不到/损坏都返回 []（读过滤、展示场景用，不抛错）。 */
    function readNodesSafe() {
        try {
            return readStoreStrict().paperTree.nodes;
        } catch (error) {
            log(`[v4-papers-store] 读取 nodes 失败：${String(error?.message ?? error)}`);
            return [];
        }
    }

    /** 原子写 + 写前 .bak + 写后复验；复验失败从 .bak 还原。 */
    function writeStoreChecked(next) {
        const nodeCount = next.paperTree.nodes.length;
        try {
            writeAtomicJson(file, next, { mode: 0o644, backup: true });
            const check = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!isPlainObject(check) || !isPlainObject(check.paperTree) || !Array.isArray(check.paperTree.nodes)) {
                throw new Error('复验失败：结构异常');
            }
            if (check.paperTree.nodes.length !== nodeCount) throw new Error('复验失败：节点数与写入不一致');
        } catch (error) {
            try {
                if (fs.existsSync(`${file}.bak`)) fs.copyFileSync(`${file}.bak`, file);
            } catch { /* 还原失败也只记录 */ }
            log(`[v4-papers-store] 写回失败：${String(error?.message ?? error)}`);
            throw makeError(500, 'PUBLISH_WRITE_FAILED', `写回 papers.json 失败，已尝试从 .bak 还原：${String(error?.message ?? error)}`);
        }
    }

    /** 进程内互斥执行（读-改-写）。 */
    function run(fn) {
        return mutex.run(fn);
    }

    return { file, readStoreStrict, readNodesSafe, writeStoreChecked, run };
}
