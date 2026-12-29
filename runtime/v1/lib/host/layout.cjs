/**
 * 版面分析（正文宽度 + 插图位置 + 倾斜校正）的宿主侧调用方。
 *
 * 算法**原样继承**用户的 `图片版面分析/layout_probe.py`（逐字搬进
 * `src/host/layout/layout_probe.py`），本文件只做三件事：
 *
 *   1. 找一个**带 Pillow 的 Python**（DSH 自带的运行时里就有；也允许配置指定）；
 *   2. 用它跑那个脚本，把 `--json` 的输出解析出来；
 *   3. 需要摆正时让它把摆正后的整图导出来，并把该返回的路径/URL 说清楚。
 *
 * 拿不到 Python 或 Pillow 时**如实报告不可用**，绝不静默降级——手动拖框那条路
 * 一直可用，所以"自动"不可用只是少一层便利，不该让人以为分析跑过了。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** 脚本路径（随插件一起分发）。 */
const PROBE_SCRIPT = path.join(__dirname, 'layout', 'layout_probe.py');

/** DSH 自带运行时的 Python（本机路径；不存在就跳过）。 */
function bundledPython() {
    const home = process.env.HOME ?? '';
    if (home === '') return [];
    return [
        path.join(home, '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3'),
        path.join(home, '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python')
    ];
}

/**
 * 候选 Python 解释器（按优先级）。
 * @param configured 配置里指定的解释器（最优先）。
 * @returns {string[]} 候选路径/命令。
 */
function pythonCandidates(configured) {
    const list = [];
    if (typeof configured === 'string' && configured.trim() !== '') list.push(configured.trim());
    list.push(...bundledPython());
    // Windows 上一般是 `py`（启动器）或 `python`；macOS/Linux 是 `python3`
    list.push('python3', 'python');
    if (process.platform === 'win32') list.push('py');
    return list;
}

/**
 * 探测哪个解释器**既有 Pillow 又能跑我们的脚本**。
 *
 * 结果缓存：每次分析都启动 Python 问一遍太浪费（探测约 100ms）。
 *
 * @param options.configured 配置里指定的解释器。
 * @param options.refresh 忽略缓存强制重探。
 * @returns {{available: boolean, python: string|null, pillow: string|null, error: string|null}}
 */
/**
 * 探针缓存**按解释器分键**。
 * 早先是一个全局变量：换个解释器还是拿到旧结论，而且"没装 Pillow"这种**负结果**
 * 会一直粘着不失效（用户装好了也还说不可用）。
 */
const probeCache = new Map();
function findPython(options = {}) {
    const key = String(options.configured ?? '');
    if (options.refresh !== true && probeCache.has(key)) return probeCache.get(key);

    const tried = [];
    for (const candidate of pythonCandidates(options.configured)) {
        const run = spawnSync(candidate, ['-c', 'import PIL, sys; print(PIL.__version__); print(sys.version.split()[0])'], {
            timeout: 20000,
            encoding: 'utf8'
        });
        if (run.error !== undefined && run.error !== null) {
            tried.push(`${candidate}: ${run.error.code ?? run.error.message}`);
            continue;
        }
        if (run.status !== 0) {
            tried.push(`${candidate}: ${String(run.stderr ?? '').trim().split('\n').slice(-1)[0] ?? `exit ${run.status}`}`);
            continue;
        }
        const lines = String(run.stdout ?? '').trim().split('\n');
        probeCache.set(key, {
            available: true,
            python: candidate,
            pillow: lines[0] ?? null,
            pythonVersion: lines[1] ?? null,
            error: null
        });
        return probeCache.get(key);
    }

    probeCache.set(key, {
        available: false,
        python: null,
        pillow: null,
        pythonVersion: null,
        error: `找不到带 Pillow 的 Python（试过 ${tried.length} 个）。装一个即可：pip3 install Pillow`
    });
    return probeCache.get(key);
}

/** 清掉探测缓存（改了配置之后调用）。 */
function resetProbe() {
    probeCache.clear();
}

/**
 * 跑一次版面分析。
 *
 * @param options.imagePath 要分析的图片（绝对路径）。
 * @param options.python 指定的解释器（可选）。
 * @param options.saveDeskewDir 需要摆正时，把摆正后的整图写到哪个目录。
 * @param options.deskew 是否允许倾斜校正（默认允许）。
 * @param options.timeoutMs 超时（默认 60s；脚本实测约 150ms/张，留足余量）。
 * @param options.maxWidth 分析前缩放宽上限（默认脚本自带的 1600）。
 * @returns {{ok: boolean, data: object|null, error: string|null, python: string|null, deskewedPath: string|null, stderr: string|null}}
 */
function analyzeLayout(options = {}) {
    const imagePath = String(options.imagePath ?? '');
    if (imagePath === '' || !fs.existsSync(imagePath)) {
        return { ok: false, data: null, error: `图片不存在：${imagePath}`, python: null, deskewedPath: null, stderr: null };
    }
    // options.script：测试窗口用（可在同目录指定另一份探针脚本）；不传时仍是原 PROBE_SCRIPT。
    const scriptPath = typeof options.script === 'string' && options.script.trim() !== ''
        ? path.resolve(options.script)
        : PROBE_SCRIPT;
    if (!fs.existsSync(scriptPath)) {
        return { ok: false, data: null, error: `找不到分析脚本：${scriptPath}`, python: null, deskewedPath: null, stderr: null };
    }

    // 路由传进来的字段叫 `python`；这里兼容两种写法（早先只认 `configured`，
    // 结果"配置里指定解释器"被静默忽略，只是碰巧被探测接口热了缓存才显得能用）
    const probe = findPython({ ...options, configured: options.configured ?? options.python });
    if (!probe.available) {
        return { ok: false, data: null, error: probe.error, python: null, deskewedPath: null, stderr: null };
    }

    const args = [scriptPath, imagePath, '--json'];
    let saveDeskewDir = null;
    if (typeof options.saveDeskewDir === 'string' && options.saveDeskewDir !== '') {
        saveDeskewDir = options.saveDeskewDir;
        fs.mkdirSync(saveDeskewDir, { recursive: true });
        args.push('--save-deskew', saveDeskewDir);
    }
    if (options.deskew === false) args.push('--no-deskew');
    if (Number.isFinite(Number(options.maxWidth)) && Number(options.maxWidth) > 0) {
        args.push('--max-width', String(Math.round(Number(options.maxWidth))));
    }
    // 扫描件降噪：off / light / strong，默认 off；只有合法档位才透传给探针。
    const denoise = String(options.denoise ?? 'off');
    if (denoise === 'light' || denoise === 'strong') args.push('--denoise', denoise);

    const run = spawnSync(probe.python, args, {
        timeout: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 60000,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024
    });
    if (run.error !== undefined && run.error !== null) {
        return {
            ok: false, data: null, python: probe.python,
            error: `启动分析失败：${run.error.code ?? run.error.message}`, deskewedPath: null, stderr: null
        };
    }
    if (run.status !== 0) {
        const tail = String(run.stderr ?? '').trim().split('\n').slice(-3).join(' / ');
        return {
            ok: false, data: null, python: probe.python,
            error: `分析失败（exit ${run.status}）：${tail || '没有错误输出'}`, deskewedPath: null, stderr: run.stderr ?? null
        };
    }

    let data = null;
    try {
        data = JSON.parse(String(run.stdout ?? ''));
    } catch (error) {
        return {
            ok: false, data: null, python: probe.python,
            error: `分析输出不是 JSON：${error?.message ?? error}`, deskewedPath: null, stderr: String(run.stderr ?? '').slice(0, 500)
        };
    }
    // 单文件时脚本输出的是对象；万一以后变成数组也认第一种
    if (Array.isArray(data)) data = data[0] ?? null;
    if (data === null || typeof data !== 'object') {
        return { ok: false, data: null, python: probe.python, error: '分析结果为空', deskewedPath: null, stderr: null };
    }

    // 摆了正就把导出的整图路径找出来（脚本按文件名写到目录里，名字与源文件同名）
    let deskewedPath = null;
    if (saveDeskewDir !== null && data?.rotation?.applied === true) {
        const candidate = path.join(saveDeskewDir, path.basename(imagePath));
        if (fs.existsSync(candidate)) deskewedPath = candidate;
    }
    return { ok: true, data, python: probe.python, error: null, deskewedPath, stderr: String(run.stderr ?? '') || null };
}

module.exports = {
    PROBE_SCRIPT,
    pythonCandidates,
    findPython,
    resetProbe,
    analyzeLayout
};
