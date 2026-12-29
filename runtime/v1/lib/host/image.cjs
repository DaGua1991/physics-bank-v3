/**
 * 图片字节的预处理：发给模型前把大图缩小。
 *
 * 这段原来是云端识别模块（`llm-ocr.cjs`）里的一部分——云端已经按用户要求去掉，
 * 但"识别前压缩"对本地模型同样有用（模型前向更省时间），所以搬到独立模块。
 *
 * **为什么值得做**：截图动辄 2~4 MB，base64 之后还要再大 1/3；
 * 而模型的输入分辨率远小于此（DeepSeek 侧约 1300×1300 封顶），
 * 更大的图既不会更清晰、也不会更贵，**只会更慢**。实测 9.3MB → 739KB，耗时 82ms。
 *
 * 用 macOS 自带的 `sips`（系统命令，不引依赖）；拿不到就把原图原样发出去，
 * 并在结果里如实标注 `resized: false` 与原因。
 */

/**
 * 上传前把图缩小到长边 `maxEdge`。
 *
 * **为什么值得做**：DeepSeek 收到图之后会自己缩到约 1300×1300（每图 token 上限 1024），
 * 也就是说再大的图既不会更清晰、也不会更贵，**只会让上传更慢**。截图动辄 2~4 MB，
 * base64 之后还要再大 1/3，附件服务又要落盘一次——这些都白花时间。
 *
 * 用 macOS 自带的 `sips`（系统命令，不引依赖）；拿不到就把原图原样发出去，
 * 并在结果里如实标注 `resized: false`。
 *
 * @param options.data 图片字节。
 * @param options.name 文件名（决定临时文件后缀）。
 * @param options.maxEdge 长边上限（默认 1300）。
 * @param options.minBytes 小于这个字节数就不折腾（默认 600KB）。
 * @returns {Promise<{data: Buffer, resized: boolean, reason: string|null, beforeBytes: number, afterBytes: number}>}
 */
/**
 * 候选 Python 解释器（按优先级）。
 *
 * ⚠️ 必须**接版面分析那条链的解析**（`layout.cjs`）：它会找到"有 Pillow 的那个解释器"
 * ——包括 **DSH 自带运行时里的 Python**。我第一版只试了系统 `python3`/`python`，
 * 于是在本机就报了 `pillow-missing`（系统 python3 没装 Pillow，而自带运行时里有）。
 */
function shrinkPythonCandidates() {
    const list = [];
    try {
        const layout = require('./layout.cjs');
        if (typeof layout.findPython === 'function') {
            const found = layout.findPython();
            // 返回可能是字符串，也可能是 `{ python, source }` 这类对象——两种都认
            const resolved = typeof found === 'string' ? found : (found?.python ?? found?.path ?? null);
            if (typeof resolved === 'string' && resolved !== '') list.push(resolved);
        }
        if (typeof layout.pythonCandidates === 'function') {
            const bundled = layout.pythonCandidates(undefined);
            if (Array.isArray(bundled)) list.push(...bundled);
        }
    } catch {
        /* 版面分析模块不可用时退回 PATH 里的解释器 */
    }
    list.push(...(process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']));
    return [...new Set(list.filter((entry) => typeof entry === 'string' && entry !== ''))];
}

/**
 * 用 Pillow 缩小一张图（跨平台；Windows 上也生效）。
 *
 * 为什么不用 `spawnSync('python3', ['-c', '...'])`：`-c` 里的引号在 Windows 上很难写对，
 * 所以放一个脚本文件（随插件分发）更稳。Pillow 本来就是版面分析那条链的依赖。
 *
 * @returns {object} 与 shrinkImage 相同的返回结构（失败时 `reason` 说明原因，不抛）。
 */
function pillowShrink({ before, result, maxEdge }) {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { spawnSync } = require('node:child_process');
    const script = path.join(__dirname, 'layout', 'shrink_image.py');
    if (!fs.existsSync(script)) {
        result.reason = 'pillow-script-missing';
        return result;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-shrink-py-'));
    const source = path.join(dir, 'in.png');
    const target = path.join(dir, 'out.png');
    try {
        fs.writeFileSync(source, before);
        let lastReason = 'python-missing';
        for (const python of shrinkPythonCandidates()) {
            const run = spawnSync(python, [script, source, target, String(Math.max(64, Math.round(maxEdge)))], {
                encoding: 'utf8',
                timeout: 30000,
                cwd: dir
            });
            if (run.error !== undefined && run.error !== null) {
                lastReason = `python-missing:${python}`;
                continue;   // 这个解释器没有，试下一个
            }
            if (run.status === 2) { result.reason = 'pillow-missing'; return result; }
            if (run.status !== 0 || !fs.existsSync(target)) {
                lastReason = `python-failed:${python}:exit=${run.status}`;
                continue;
            }
            const after = fs.readFileSync(target);
            if (after.length === 0 || after.length >= before.length) {
                result.reason = 'no-gain';
                return result;
            }
            result.data = after;
            result.resized = true;
            result.afterBytes = after.length;
            return result;
        }
        result.reason = lastReason;
        return result;
    } catch (error) {
        result.reason = `shrink-error:${error?.message ?? error}`;
        return result;
    } finally {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* 临时目录删不掉不影响识别 */
        }
    }
}

async function shrinkImage({ data, name = 'shot.png', maxEdge = 1300, minBytes = 600 * 1024 }) {
    const before = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const result = { data: before, resized: false, reason: null, beforeBytes: before.length, afterBytes: before.length };
    if (before.length < minBytes) {
        result.reason = 'already-small';
        return result;
    }
    // macOS 有 sips 就用它（快、无依赖）；其它平台（或 sips 失败）走 Pillow 脚本
    if (process.platform !== 'darwin') {
        return pillowShrink({ before, result, target: null, maxEdge: Number(maxEdge) || 1300 });
    }

    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { spawnSync } = require('node:child_process');
    const ext = (/\.(png|jpe?g|webp)$/i.exec(String(name))?.[0] ?? '.png').toLowerCase();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-shrink-'));
    const source = path.join(dir, `in${ext}`);
    const target = path.join(dir, `out${ext}`);
    try {
        fs.writeFileSync(source, before);
        const run = spawnSync('sips', ['-Z', String(Math.max(64, Math.round(Number(maxEdge) || 1300))), source, '--out', target], {
            timeout: 20000,
            stdio: 'ignore'
        });
        if (run.status !== 0 || !fs.existsSync(target)) {
            // sips 也有失败的时候（少见格式）→ 退回 Pillow
            return pillowShrink({ before, result, maxEdge: Number(maxEdge) || 1300 });
        }
        const after = fs.readFileSync(target);
        // 只在小了才用（sips 偶尔会因格式原因变大）
        if (after.length === 0 || after.length >= before.length) {
            result.reason = 'no-gain';
            return result;
        }
        result.data = after;
        result.resized = true;
        result.afterBytes = after.length;
        return result;
    } catch (error) {
        result.reason = `shrink-error:${error?.message ?? error}`;
        return result;
    } finally {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* 临时目录删不掉不影响识别 */
        }
    }
}

module.exports = { shrinkImage };
