#!/usr/bin/env node
/**
 * 硬编码门禁（M0）。
 * 规则：扫描 runtime/**、scripts/**；存量登记在 scripts/v4-hardcode-baseline.json，只减不增；新增命中即失败。
 * 用法：
 *   node scripts/check-no-hardcode.mjs                # 校验（默认）
 *   node scripts/check-no-hardcode.mjs --json          # 机器可读
 *   node scripts/check-no-hardcode.mjs --update-baseline [--force]   # 写基线；增量需 --force
 * 规则说明见《M0-配置整备详细方案》§8。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = path.join(ROOT, 'scripts', 'v4-hardcode-baseline.json');
const SCAN_ROOTS = ['runtime', 'scripts'];
const EXTENSIONS = new Set(['.cjs', '.mjs', '.js', '.py', '.sh', '.plist', '.cmd', '.bat']);
const SELF_FILES = new Set(['scripts/check-no-hardcode.mjs', 'scripts/v4-hardcode-baseline.json']);
const SKIP_PREFIXES = ['runtime/test/', 'tests/', 'runtime/v2/vendor/gua-judge/data/'];

/** 规则表：id、说明、正则、允许出现的文件（白名单不计数）。 */
export const RULES = [
    {
        id: 'R1',
        desc: '用户目录绝对路径字面量',
        test: /(\/Users\/[A-Za-z0-9_.-]+|\/home\/[A-Za-z0-9_.-]+|C:\\\\Users\\\\|Documents[\/\\]+物理题库)/,
        allow: []
    },
    {
        id: 'R2',
        desc: 'homedir() 调用',
        test: /\bhomedir\s*\(/,
        allow: ['runtime/v4/config/load.mjs']
    },
    {
        id: 'R3',
        desc: 'process.cwd() 调用',
        test: /process\.cwd\s*\(/,
        allow: []
    },
    {
        id: 'R4',
        desc: '端口 8799/5178 字面量',
        test: /(?<![\d.])(8799|5178)(?![\d.])/,
        // 白名单（M6 登记，逐项有理由）：
        //   config/load.mjs            —— 配置默认值唯一定义处
        //   service.sh / service-cli.cjs —— 启动入口默认端口（PB3_PORT/PB_PORT 可覆盖）
        //   autostart.sh / install-linux.sh / setup-windows.cjs / start-windows.cmd —— 启动入口缺省端口（env 可覆盖）
        //   lan-server.cjs / lan-init.mjs / lan.sh —— 已停用的 LAN 第二宿主（v4 单入口 8799，代码留作备查）
        allow: [
            'runtime/v4/config/load.mjs', 'scripts/service.sh', 'scripts/service-cli.cjs',
            'scripts/autostart.sh', 'scripts/install-linux.sh', 'scripts/setup-windows.cjs', 'scripts/start-windows.cmd',
            'runtime/lan-server.cjs', 'scripts/lan-init.mjs', 'scripts/lan.sh'
        ]
    },
    {
        id: 'R5',
        desc: '平台命令未守卫（osascript/launchctl/pkill/lsof）',
        test: /\b(osascript|launchctl|pkill|lsof)\b/,
        // 白名单（M6 登记，逐项有理由）：
        //   v4-sandbox.sh / service.sh —— shell 内按平台条件使用 lsof/launchctl（沙箱/服务管理）
        //   platform.cjs —— pkill 等仅非 Windows 分支使用（自带平台分支）
        //   pdf2image 两套（lib + src）—— macOS 专用 osascript 文件选择框（TOOLS.osascript === null 已判空）
        //   word-import/docx2pdf.py —— macOS Word 转 PDF（osascript 为该脚本唯一实现方式）
        //   autostart.sh / lan.sh —— macOS launchctl 自启/局域网管理脚本（lan 宿主已停用）
        allow: [
            'scripts/v4-sandbox.sh', 'scripts/service.sh', 'runtime/platform.cjs',
            'runtime/v2/tools/pdf2image/lib/host/gs.cjs', 'runtime/v2/tools/pdf2image/lib/host/pick.cjs',
            'runtime/v2/tools/pdf2image/src/host/gs.cjs', 'runtime/v2/tools/pdf2image/src/host/pick.cjs',
            'runtime/v2/tools/word-import/docx2pdf.py', 'scripts/autostart.sh', 'scripts/lan.sh'
        ]
    }
];

function isCommentLine(line) {
    const trimmed = line.trim();
    return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#') || trimmed.startsWith('--') || trimmed.startsWith('<!--');
}

/** 扫描一段文本，返回 [{ rule, line, text }]（已跳过整行注释与白名单文件）。 */
export function scanContent(text, relPath) {
    const hits = [];
    const lines = String(text).split(/\r?\n/);
    for (const rule of RULES) {
        if (rule.allow.includes(relPath)) continue;
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            if (!line || isCommentLine(line)) continue;
            if (rule.test.test(line)) hits.push({ rule: rule.id, line: index + 1, text: line.trim().slice(0, 160) });
        }
    }
    return hits;
}

function walk(rootDir, dir, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '__pycache__') continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(rootDir, full).split(path.sep).join('/');
        if (entry.isDirectory()) {
            if (SKIP_PREFIXES.some((prefix) => `${rel}/`.startsWith(prefix))) continue;
            walk(rootDir, full, out);
        } else if (entry.isFile()) {
            if (SELF_FILES.has(rel)) continue;
            if (SKIP_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
            if (!EXTENSIONS.has(path.extname(entry.name))) continue;
            out.push(rel);
        }
    }
    return out;
}

/** 统计一次扫描结果：{ 'file': { 'R1': n } } 与命中的样例行。 */
export function collect(rootDir = ROOT) {
    const counts = {};
    const samples = {};
    const files = [];
    for (const scanRoot of SCAN_ROOTS) {
        const base = path.join(rootDir, scanRoot);
        if (!fs.existsSync(base)) continue;
        for (const rel of walk(rootDir, base)) files.push(rel);
    }
    for (const rel of files) {
        const text = fs.readFileSync(path.join(rootDir, rel), 'utf8');
        const hits = scanContent(text, rel);
        if (hits.length === 0) continue;
        counts[rel] = {};
        samples[rel] = {};
        for (const hit of hits) {
            counts[rel][hit.rule] = (counts[rel][hit.rule] ?? 0) + 1;
            (samples[rel][hit.rule] ??= []).push(`L${hit.line}: ${hit.text}`);
        }
    }
    return { files, counts, samples };
}

export function readBaseline(file = BASELINE_FILE) {
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return raw && typeof raw.entries === 'object' ? raw : { version: 1, entries: {} };
    } catch {
        return { version: 1, entries: {} };
    }
}

function compare(current, baseline) {
    const violations = [];
    const shrinkable = [];
    let baselineHits = 0;
    const allFiles = new Set([...Object.keys(current), ...Object.keys(baseline.entries ?? {})]);
    for (const file of [...allFiles].sort()) {
        const cur = current[file] ?? {};
        const base = baseline.entries?.[file] ?? {};
        const rules = new Set([...Object.keys(cur), ...Object.keys(base)]);
        for (const rule of [...rules].sort()) {
            const c = cur[rule] ?? 0;
            const b = base[rule] ?? 0;
            baselineHits += b;
            if (c > b) violations.push({ file, rule, count: c, baseline: b, delta: c - b });
            else if (c < b) shrinkable.push({ file, rule, count: c, baseline: b });
        }
    }
    return { violations, shrinkable, baselineHits };
}

function main() {
    const args = new Set(process.argv.slice(2));
    const wantsJson = args.has('--json');
    const update = args.has('--update-baseline');
    const force = args.has('--force');
    const { files, counts, samples } = collect();

    if (update) {
        const existing = readBaseline();
        const grown = [];
        for (const [file, rules] of Object.entries(counts)) {
            for (const [rule, count] of Object.entries(rules)) {
                const before = existing.entries?.[file]?.[rule] ?? 0;
                if (count > before) grown.push(`${file} ${rule}: ${before} → ${count}`);
            }
        }
        if (grown.length > 0 && !force) {
            console.error(`基线只允许下调：下列条目会变大或新增，如确认请加 --force：\n  ${grown.join('\n  ')}`);
            process.exit(2);
        }
        const payload = { version: 1, generatedAt: new Date().toISOString(), note: '存量基线，只减不增；--update-baseline --force 才可扩张', entries: counts };
        fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(payload, null, 2)}\n`);
        console.log(`基线已写入：${path.relative(ROOT, BASELINE_FILE)}（${Object.keys(counts).length} 个文件，${Object.values(counts).reduce((sum, rules) => sum + Object.values(rules).reduce((a, b) => a + b, 0), 0)} 处命中）`);
        process.exit(0);
    }

    const baseline = readBaseline();
    const { violations, shrinkable, baselineHits } = compare(counts, baseline);
    const details = violations.map((item) => ({ ...item, samples: samples[item.file]?.[item.rule] ?? [] }));
    const total = baselineHits + violations.reduce((sum, item) => sum + item.delta, 0);

    if (wantsJson) {
        console.log(JSON.stringify({ scanned: files.length, violations: violations.length, baselineHits, currentHits: total, shrinkable, details }, null, 2));
    } else {
        console.log(`硬编码门禁：扫描 ${files.length} 个文件；存量基线 ${baselineHits} 处；新增/超出 ${violations.length} 处`);
        for (const item of details) {
            console.log(`  ✗ ${item.file} ${item.rule}: 当前 ${item.count}（基线 ${item.baseline}，多 ${item.delta}）`);
            for (const sample of item.samples.slice(0, 3)) console.log(`      ${sample}`);
        }
        if (shrinkable.length > 0) {
            console.log(`  可下调的基线条目 ${shrinkable.length} 条（改好了请跑 --update-baseline 收敛基线）：`);
            for (const item of shrinkable.slice(0, 10)) console.log(`      ${item.file} ${item.rule}: ${item.baseline} → ${item.count}`);
        }
    }
    process.exit(violations.length > 0 ? 1 : 0);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
