/**
 * M6 · CR-03 扩面：把 v4 工具链配置项映射到 v3 实际读取的环境变量。
 *   xelatexBin → XELATEX      （runtime/v1/lib/host/proc.cjs tools()）
 *   gsBin      → GS_BIN       （同上）
 *   pythonBin  → PHYSICS_PYTHON（runtime/platform.cjs pythonBin()/pythonBinWith()）
 * 规则：仅当目标 env 未显式设置且 config 有值时注入；返回本次注入的 env 名列表（供日志/测试）。
 * 不写文件、不探测可执行性（探测由 doctor 与运行期各自负责）。
 */
export function applyToolchainEnv(config, env = process.env) {
    const applied = [];
    const pairs = [
        ['xelatexBin', 'XELATEX'],
        ['gsBin', 'GS_BIN'],
        ['pythonBin', 'PHYSICS_PYTHON']
    ];
    for (const [key, envName] of pairs) {
        const value = config && typeof config[key] === 'string' ? config[key].trim() : '';
        if (!value) continue;
        if (env[envName] !== undefined && env[envName] !== '') continue;
        env[envName] = value;
        applied.push(envName);
    }
    return applied;
}
