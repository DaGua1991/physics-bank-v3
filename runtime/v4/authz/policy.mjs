/**
 * 路由守护表（M2 · CR-02）：白名单式。未列出的路径一律仅 admin。
 * 设计：v1 路由用"精确路径 + 方法"；v2/v4 用"前缀 + 方法（'*' 表示任意）"。
 * 方法不受支持时回落到默认（admin），让路由自己返回 405。
 */
const ALL = ['admin', 'teacher', 'student'];
const AT = ['admin', 'teacher'];
const ADMIN = ['admin'];

/** 公开（免认证）请求判定：仅静态壳资源、静态素材与登录/健康检查。 */
export function isPublicRequest(method, pathname) {
    const m = String(method || 'GET').toUpperCase();
    if (m === 'POST' && pathname === '/physics-bank-v4/auth/login') return true;
    if (m !== 'GET' && m !== 'HEAD') return false;
    if (pathname === '/' || pathname === '/index.html') return true;
    if (pathname === '/healthz') return true;
    if (pathname === '/physics-bank-v4/health') return true;
    if (pathname === '/physics-bank-v4/public/landing') return true; // 登录舞台公开计数（无题面/用户数据）
    if (pathname === '/physics-bank-v4/assets' || pathname.startsWith('/physics-bank-v4/assets/')) return true;
    if (pathname === '/physics-bank-v2' || pathname === '/physics-bank-v2/') return true;
    if (pathname === '/physics-bank-v2/index.html' || pathname === '/physics-bank-v2/pdf2img.html') return true;
    if (pathname === '/physics-bank-v2/styles.css') return true;
    if (pathname.startsWith('/physics-bank-v2/assets/')) return true;
    if (pathname.startsWith('/physics-bank-v2/vendor/')) return true;
    return false;
}

/** v1 精确路径规则（先匹配先生效）。 */
const V1_RULES = [
    { id: 'v1.read.items', methods: ['GET'], paths: ['/physics-bank/items'], roles: ALL, project: true },
    { id: 'v1.read.texts', methods: ['POST'], paths: ['/physics-bank/item-texts'], roles: ALL, project: true },
    { id: 'v1.read.meta', methods: ['GET'], paths: ['/physics-bank/asset', '/physics-bank/catalog', '/physics-bank/knowledge-points'], roles: ALL },
    { id: 'v1.config.read', methods: ['GET'], paths: ['/physics-bank/config'], roles: AT },
    { id: 'v1.read.preview', methods: ['POST'], paths: ['/physics-bank/preview', '/physics-bank/preview/clean', '/physics-bank/similar', '/physics-bank/selection/resolve'], roles: AT },
    // M8：题面加工/草稿/暂存/扫描/入库属编辑导入能力，收紧为仅 admin（教师走投稿）
    { id: 'v1.tool.polish', methods: ['POST'], paths: ['/physics-bank/polish', '/physics-bank/report', '/physics-bank/layout/image', '/physics-bank/layout/test'], roles: ADMIN },
    { id: 'v1.draft', methods: ['GET', 'POST', 'DELETE'], paths: ['/physics-bank/draft', '/physics-bank/draft/figs', '/physics-bank/draft/save', '/physics-bank/draft/source'], roles: ADMIN },
    { id: 'v1.staging', methods: ['GET', 'POST', 'DELETE'], paths: ['/physics-bank/staging/batches', '/physics-bank/staging/batches/close', '/physics-bank/staging/item', '/physics-bank/staging/item/preview', '/physics-bank/staging/item/discard'], roles: ADMIN },
    { id: 'v1.tex', methods: ['POST'], paths: ['/physics-bank/tex-scan', '/physics-bank/tex/file-bodies'], roles: ADMIN },
    { id: 'v1.purge', methods: ['POST'], paths: ['/physics-bank/trash/purge'], roles: [], code: 'PURGE_DISABLED', message: '迁移期已关闭彻底删除，请使用回收站软删' },
    { id: 'v1.commit', methods: ['POST'], paths: ['/physics-bank/commit', '/physics-bank/staging/item/confirm', '/physics-bank/tex/auto-import'], roles: ADMIN, denyHint: '教师不能直接入库，请提交投稿（/physics-bank-v4/submissions）' },
    { id: 'v1.build', methods: ['POST'], paths: ['/physics-bank/build'], roles: AT },
    { id: 'v1.write', methods: ['POST'], paths: ['/physics-bank/items/update', '/physics-bank/items/delete', '/physics-bank/items/derived', '/physics-bank/items/figure', '/physics-bank/items/rebuild', '/physics-bank/catalog/save', '/physics-bank/knowledge/save', '/physics-bank/trash/restore'], roles: ADMIN },
    { id: 'v1.trash.read', methods: ['GET'], paths: ['/physics-bank/trash'], roles: ADMIN }
];

/** v2 前缀规则（按顺序首次命中；更具体的前缀写前面）。 */
const V2_RULES = [
    { id: 'v2.intake.commit', prefix: '/physics-bank-v2/intake/commit', methods: ['*'], roles: ADMIN, denyHint: '教师不能直接入库，请提交投稿（/physics-bank-v4/submissions）' },
    { id: 'v2.intake', prefix: '/physics-bank-v2/intake', methods: ['*'], roles: ADMIN },
    { id: 'v2.jobs', prefix: '/physics-bank-v2/jobs', methods: ['GET'], roles: AT },
    // M4：精品卷树读放开给全员（学生响应由投影过滤成“可见已发布卷 + 祖先文件夹”）；写仍 AT
    { id: 'v2.papers.write', prefix: '/physics-bank-v2/papers', methods: ['POST', 'PATCH', 'DELETE', 'PUT'], roles: AT },
    { id: 'v2.papers.read', prefix: '/physics-bank-v2/papers', methods: ['GET', 'HEAD'], roles: ALL },
    // M4：教师导出（v3 原生 build → storage/files/download）
    { id: 'v2.storage.download', prefix: '/physics-bank-v2/storage/files/download', methods: ['GET', 'HEAD'], roles: AT },
    { id: 'v2.features', prefix: '/physics-bank-v2/features', methods: ['GET'], roles: ALL },
    // M10（D2）：师生试卷详情题卡复用 v3 TikZ 渲染（POST /tikz/render 与 GET /tikz/<hash>.png）
    { id: 'v2.tikz', prefix: '/physics-bank-v2/tikz', methods: ['GET', 'HEAD', 'POST'], roles: ALL },
    { id: 'v2.prefs', prefix: '/physics-bank-v2/prefs', methods: ['*'], roles: ALL },
    { id: 'v2.items', prefix: '/physics-bank-v2/items', methods: ['GET'], roles: ALL, project: true },
    { id: 'v2.selection', prefix: '/physics-bank-v2/selection/resolve', methods: ['*'], roles: AT },
    { id: 'v2.settings.read', prefix: '/physics-bank-v2/settings', methods: ['GET'], roles: ADMIN },
    { id: 'v2.settings.write', prefix: '/physics-bank-v2/settings', methods: ['POST', 'PUT', 'PATCH', 'DELETE'], roles: [], code: 'DISABLED_IN_V4', message: 'v4 模式不支持在界面切换题库根或写入设置，请修改 config.local.json 并重启' }
];

/** v4 自己的前缀规则。 */
const V4_RULES = [
    { id: 'v4.auth', prefix: '/physics-bank-v4/auth', methods: ['*'], roles: ALL },
    { id: 'v4.teacher', prefix: '/physics-bank-v4/teacher', methods: ['*'], roles: AT },
    // M3 协作域：收藏 / 纠错 / 投稿（细粒度归属在处理器内判）
    { id: 'v4.favorites', prefix: '/physics-bank-v4/me/favorites', methods: ['*'], roles: ALL },
    // M8：试卷收藏（仅教师/管理员）与我的空间概要
    { id: 'v4.paper-favorites', prefix: '/physics-bank-v4/me/paper-favorites', methods: ['*'], roles: AT },
    { id: 'v4.me-space', prefix: '/physics-bank-v4/me/space', methods: ['GET'], roles: AT },
    { id: 'v4.corrections', prefix: '/physics-bank-v4/corrections', methods: ['*'], roles: ALL },
    { id: 'v4.submissions', prefix: '/physics-bank-v4/submissions', methods: ['*'], roles: AT },
    // M4 试卷发布 / 我的试卷 / 导出作业
    { id: 'v4.papers.publish', prefix: '/physics-bank-v4/papers', methods: ['*'], roles: AT },
    { id: 'v4.my-papers', prefix: '/physics-bank-v4/my-papers', methods: ['*'], roles: ['student'] },
    { id: 'v4.exports', prefix: '/physics-bank-v4/exports', methods: ['*'], roles: ALL },
    // M5 管理与系统（overview / audit / reindex）
    { id: 'v4.admin', prefix: '/physics-bank-v4/admin', methods: ['*'], roles: ADMIN }
];

/**
 * M10（D1）：非管理员（教师/学生）读取 `/physics-bank/asset` 的白名单。
 * 只允许题库题图：scope=bank 且 path=<题号>/fig/<图片名>（png/jpg/jpeg/webp/gif/svg）。
 * q.tex / meta.yml / drafts / staging / preview 等源文件一律拒绝（防止学生绕过答案投影）。
 */
const ASSET_IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;
export function isAllowedAssetForNonAdmin(scope, relativePath) {
    if (scope !== 'bank') return false;
    const rel = String(relativePath ?? '').replace(/\\/g, '/');
    if (rel === '' || rel.startsWith('/') || rel.includes('\0')) return false;
    const segments = rel.split('/');
    if (segments.length !== 3) return false;
    const [qid, dir, file] = segments;
    if (qid === '' || qid === '.' || qid === '..') return false;
    if (dir !== 'fig') return false;
    if (file === '' || file === '.' || file === '..') return false;
    return ASSET_IMAGE_EXT.test(file);
}

function matchesMethod(rule, method) {
    return rule.methods.includes('*') || rule.methods.includes(method);
}

function toResult(rule) {
    return {
        id: rule.id,
        roles: rule.roles,
        project: rule.project === true,
        code: rule.code ?? null,
        message: rule.message ?? null,
        hint: rule.denyHint ?? null
    };
}

/**
 * 匹配策略：返回 {id, roles, project, code, message, hint}。
 * 未命中任何规则 → 默认仅 admin。
 */
export function matchPolicy(method, pathname) {
    const m = String(method || 'GET').toUpperCase();
    const path = String(pathname || '/');
    for (const rule of V1_RULES) {
        if (rule.paths.includes(path) && matchesMethod(rule, m)) return toResult(rule);
    }
    if (path === '/physics-bank-v2' ) {
        // 无前缀子路径（静态入口由 public 处理；其余走默认）
    }
    for (const rule of V2_RULES) {
        if (path === rule.prefix || path.startsWith(`${rule.prefix}/`)) {
            if (matchesMethod(rule, m)) return toResult(rule);
        }
    }
    for (const rule of V4_RULES) {
        if (path === rule.prefix || path.startsWith(`${rule.prefix}/`)) {
            if (matchesMethod(rule, m)) return toResult(rule);
        }
    }
    return { id: 'default', roles: ADMIN, project: false, code: null, message: null, hint: null };
}

export const POLICY_SUMMARY = { v1: V1_RULES.map((rule) => rule.id), v2: V2_RULES.map((rule) => rule.id), v4: V4_RULES.map((rule) => rule.id) };
