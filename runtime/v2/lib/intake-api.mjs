/**
 * v2 统一入库接口。
 *
 * 设计目标：
 *   - 前端/任务只提交 CanonicalQuestion；
 *   - 服务端统一完成 草稿 → 题图 → 元数据 → commit；
 *   - 不复制 v1 的文件系统逻辑，兼容层通过本机 v1 `/physics-bank/*` 路由完成；
 *   - 旧 `/draft`、`/draft/figs`、`/draft/save`、`/commit` 继续可用。
 *
 * 入口：
 *   POST /physics-bank-v2/intake/drafts
 *   POST /physics-bank-v2/intake/commit
 *
 * 为什么用 HTTP 转发而不是 import v1 的 CJS：
 *   v2 插件和独立版可能运行在不同目录；v1 的数据目录/会话逻辑仍以它的路由为准。
 *   统一接口只做 canonical 归一化与编排，底层文件事务仍由 v1 的 drafts/commit 保证。
 */
const PREFIX = '/physics-bank-v2/intake';
const V1 = '/physics-bank';
const MAX_BODY = 64 * 1024 * 1024;

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}

function loopback(req) {
    const address = req.socket?.remoteAddress ?? '';
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || req.lanAuthorized === true;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) { reject(Object.assign(new Error('请求体过大'), { code: 'body-too-large' })); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const text = Buffer.concat(chunks).toString('utf8').trim();
                resolve(text === '' ? {} : JSON.parse(text));
            } catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'bad-json' })); }
        });
        req.on('error', reject);
    });
}

function originOf(req) {
    return `http://${req.headers.host || '127.0.0.1'}`;
}

async function v1(req, path, body, method = 'POST') {
    const url = new URL(`${originOf(req)}${V1}${path}`);
    const session = body?.sessionId ?? new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('sessionId');
    if (session) url.searchParams.set('sessionId', session);
    const headers = { accept: 'application/json' };
    if (method !== 'GET') headers['content-type'] = 'application/json';
    if (req.headers.cookie) headers.cookie = req.headers.cookie;
    const response = await fetch(url, {
        method,
        headers,
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok !== true) {
        const error = new Error(data.message || `v1 ${path} HTTP ${response.status}`);
        error.status = response.status;
        error.code = data.code || 'v1-failed';
        throw error;
    }
    return data;
}

const ROLES = new Set(['stem', 'option', 'answer', 'analysis']);
const PLACEMENTS = new Set(['stemCenter', 'stemFlushRight', 'endFlushRight', 'answer', 'analysis', 'optionA', 'optionB', 'optionC', 'optionD']);

function normalizeFigures(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((fig) => fig && typeof fig === 'object').map((fig, index) => {
        const role = ROLES.has(fig.role) ? fig.role : 'stem';
        const slot = /^[A-D]$/i.test(String(fig.slot ?? '')) ? String(fig.slot).toUpperCase() : '';
        const placement = PLACEMENTS.has(fig.placement)
            ? fig.placement
            : role === 'option' && slot ? `option${slot}` : role === 'answer' ? 'answer' : role === 'analysis' ? 'analysis' : 'stemCenter';
        return {
            ...fig,
            key: String(fig.key ?? index + 1),
            role,
            slot,
            placement,
            widthCm: Number(fig.widthCm) > 0 ? Number(fig.widthCm) : null
        };
    });
}

function figureRef(fig, index) {
    return fig?.file ?? `fig/q${index + 1}.png`;
}

/**
 * 创建/保存一份 canonical 草稿。
 *
 * body:
 * {
 *   source: { kind, name? },
 *   title?, tex?, meta?, calibration?,
 *   figures: [{ data, widthCm?, placement?, box?, role?, slot?, key? }]
 * }
 *
 * tex 支持占位符：{{fig:key}} 或 {{fig:1}}，创建草稿后会被替换成服务端实际路径
 * （fig/q1.png …）。如果 tex 已经包含真实路径，则原样保留。
 */
async function createDraft(req, body) {
    if (typeof body?.tex !== 'string' && !Array.isArray(body?.figures)) {
        const error = new Error('intake/drafts 需要 tex 或 figures');
        error.status = 400;
        throw error;
    }
    const source = body.source && typeof body.source === 'object' ? body.source : { kind: 'blank' };
    const created = await v1(req, '/draft', { source, tex: '' });
    const draftId = created.draft?.id;
    if (!draftId) throw new Error('v1 没有返回草稿 id');

    try {
    const figures = normalizeFigures(body.figures);
    let savedDraft = created.draft;
    let savedFigures = [];
    if (figures.length > 0) {
        const figurePayload = figures.map((fig) => ({
            data: fig.data,
            widthCm: fig.widthCm,
            placement: fig.placement,
            box: fig.box ?? null,
            role: fig.role,
            slot: fig.slot,
            key: fig.key
        }));
        const saved = await v1(req, '/draft/figs', { id: draftId, figures: figurePayload });
        savedDraft = saved.draft ?? savedDraft;
        savedFigures = [...(Array.isArray(savedDraft.figs) ? savedDraft.figs : []), ...(Array.isArray(savedDraft.optionFigs) ? savedDraft.optionFigs : [])].sort((a, b) => Number(a.slot) - Number(b.slot));
    }

    const refs = figures.map((fig, index) => ({
        key: fig.key,
        role: fig.role,
        slot: fig.slot,
        placement: fig.placement,
        widthCm: fig.widthCm,
        file: figureRef(savedFigures[index], index)
    }));
    let tex = typeof body.tex === 'string' ? body.tex : '';
    for (const ref of refs) {
        const escaped = String(ref.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        tex = tex.replace(new RegExp(`\\{\\{fig:${escaped}\\}\\}`, 'g'), ref.file);
    }
    refs.forEach((ref, index) => {
        tex = tex.replace(new RegExp(`\\{\\{fig:${index + 1}\\}\\}`, 'g'), ref.file);
    });

    // 即使是空 tex 也保存；commit 时会由 v1 报 empty-tex，更准确。
    const saved = await v1(req, '/draft/save', {
        id: draftId,
        tex,
        title: typeof body.title === 'string' ? body.title : undefined,
        meta: body.meta && typeof body.meta === 'object' ? body.meta : {},
        calibration: body.calibration ?? undefined
    });
    return {
        ok: true,
        draft: saved.draft ?? savedDraft,
        figures: refs
    };
    } catch (error) {
        await v1(req, `/draft?id=${encodeURIComponent(draftId)}`, {}, 'DELETE').catch(() => {});
        throw error;
    }
}

async function commitCanonical(req, body) {
    const options = body?.options && typeof body.options === 'object' ? body.options : {};
    let draftId = typeof body?.draftId === 'string' ? body.draftId : '';
    let created = null;
    if (draftId === '') {
        created = await createDraft(req, body);
        draftId = created.draft?.id ?? '';
    }
    if (draftId === '') throw new Error('没有草稿 id');
    try {
        const overwriteTarget = typeof options.overwriteTarget === 'string' && options.overwriteTarget !== ''
            ? options.overwriteTarget
            : null;
        const appendSource = options.appendSource === true;
        const result = await v1(req, '/commit', { id: draftId, sessionId: body?.sessionId, overwriteTarget, appendSource });
        if (options.deleteDraft === true || (created !== null && options.deleteDraft !== false)) {
            await v1(req, `/draft?id=${encodeURIComponent(draftId)}`, {}, 'DELETE').catch(() => {});
        }
        return { ...result, draftId, figures: created?.figures ?? [] };
    } catch (error) {
        // 一次提交模式创建的临时草稿在 commit 失败时必须回收。
        if (created !== null) await v1(req, `/draft?id=${encodeURIComponent(draftId)}`, {}, 'DELETE').catch(() => {});
        throw error;
    }
}

export function registerIntake(ctx) {
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/drafts`,
        method: 'POST',
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            try {
                const body = await readBody(req);
                json(res, 200, await createDraft(req, body));
            } catch (error) {
                json(res, Number(error?.status) || 400, { ok: false, code: error?.code ?? 'intake-draft-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: intake drafts');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/commit`,
        method: 'POST',
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            try {
                const body = await readBody(req);
                json(res, 200, await commitCanonical(req, body));
            } catch (error) {
                json(res, Number(error?.status) || 400, { ok: false, code: error?.code ?? 'intake-commit-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: intake commit');
}
