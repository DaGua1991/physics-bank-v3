/**
 * OCR 文本 + Word 已匹配图片 → gua 片段 / 草稿。
 *
 * Word 与图片工具共用：题图落位由题型决定：
 *   - 选择/实验/填空：题干后居中（stemCenter）
 *   - 计算/解答：题末 enumerate 之后、右对齐（endFlushRight）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function splitApi() {
    const code = fs.readFileSync(path.join(HERE, '..', 'public', 'assets', 'split.js'), 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(code, sandbox, { timeout: 3000 });
    return sandbox.window?.PhysicsSplit;
}

function snippet(image, index) {
    const width = Number(image.widthCm);
    return `\\includegraphics${width > 0 ? `[width=${width.toFixed(2)}cm]` : ''}{fig/q${index + 1}.png}`;
}

function imageKey(image) {
    return image.data ?? (image.path ? fs.readFileSync(image.path).toString('base64') : '');
}

function typeOf(text, explicit) {
    const label = String(explicit ?? '');
    // 实验/填空/测量题即使没有选项，也按“题干后居中”，不能当计算题放到题末。
    if (/实验|填空|测量|读数/.test(text) && !/计算题|解答题/.test(label)) return 'stem';
    if (label === 'calculation' || /计算|解答/.test(label)) return 'calculation';
    if (label === 'choice' || /选择/.test(label)) return 'choice';
    if (label === 'stem' || /实验|填空/.test(label)) return 'stem';
    if (/[（(]\s*[）)]/.test(text) && /A\s*[.．]/.test(text)) return 'choice';
    return 'stem';
}

function insertStem(tex, block) {
    return tex.replace(/(\\djyxx|\\djyda|\\begin\{djyjiexi\}|\\end\{djyproblem\})/, `${block}\n\n$1`);
}

function insertAtEnd(tex, block) {
    // 计算题：放在最后一个 enumerate 之后、题目环境结束之前，靠右。
    const end = tex.lastIndexOf('\\end{djyproblem}');
    if (end < 0) return `${tex}\n${block}`;
    return tex.slice(0, end).replace(/\s+$/, '') + `\n\n\\begin{flushright}\n${block}\n\\end{flushright}\n\n` + tex.slice(end);
}

export function composeGua({ text, images = [], type = '' }) {
    const api = splitApi();
    if (!api?.convertWithSolution) throw new Error('v2 拆题模块未加载');
    const optionImages = images
        .map((image, index) => ({ ...image, _index: index }))
        .filter((image) => image.role === 'option' && /^[A-D]$/.test(String(image.option ?? '')));
    let question = String(text ?? '');
    if (optionImages.length > 0) {
        const byLabel = new Map(optionImages.map((image) => [String(image.option), image]));
        const args = ['A', 'B', 'C', 'D'].map((label) => {
            const image = byLabel.get(label);
            return image ? snippet(image, image._index) : '';
        });
        question = question.replace(/A\s*[.．]\s*B\s*[.．]\s*C\s*[.．]\s*D\s*[.．]/g,
            `A．${args[0]} B．${args[1]} C．${args[2]} D．${args[3]}`);
    }
    const { blocks } = api.convertWithSolution(question, { keepNumber: false, mcqBracket: true });
    let tex = (blocks ?? []).map((block) => block.tex).join('\n').trim();
    if (!tex) throw new Error('没有拆出题目片段');
    const kind = typeOf(question, type);
    const stemImages = images
        .map((image, index) => ({ ...image, _index: index }))
        .filter((image) => image.role === 'stem' || image.role === 'unknown')
        .filter((image) => !(optionImages.length > 0 && image.role === 'unknown'));
    if (stemImages.length > 0) {
        const block = stemImages.map((image) => snippet(image, image._index)).join('\n');
        tex = kind === 'calculation' ? insertAtEnd(tex, block) : insertStem(tex, block);
    }
    const tailImages = images
        .map((image, index) => ({ ...image, _index: index }))
        .filter((image) => image.role === 'answer' || image.role === 'analysis');
    if (tailImages.length > 0) {
        const block = tailImages.map((image) => snippet(image, image._index)).join('\n');
        tex = tex.replace(/\\end\{djyproblem\}\s*$/, `${block}\n\\end{djyproblem}`);
    }
    return { tex, type: kind };
}

export function figurePlacements(images = [], type = '') {
    const kind = typeOf('', type);
    return images.map((image) => {
        if (image.role === 'option' && /^[A-D]$/.test(String(image.option ?? ''))) return { placement: `option${String(image.option).toUpperCase()}`, widthCm: image.widthCm, role: 'option', slot: String(image.option).toUpperCase() };
        if (image.role === 'answer') return { placement: 'answer', widthCm: image.widthCm, role: 'answer', slot: '' };
        if (image.role === 'analysis') return { placement: 'analysis', widthCm: image.widthCm, role: 'analysis', slot: '' };
        return { placement: kind === 'calculation' ? 'endFlushRight' : 'stemCenter', widthCm: image.widthCm, role: 'stem', slot: '' };
    });
}

/** 把 OCR 文本 + 图片直接写成一份 v1 草稿。 */
export async function createDraftFromText({ origin, cookie = '', name = 'image.png', text, images = [], type = '', source = null }) {
    if (!origin) throw new Error('缺少题库 API origin');
    const headers = { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) };
    const composed = composeGua({ text, images, type });
    const figures = images.map((image, index) => {
        const data = imageKey(image);
        if (!data) return null;
        const placement = figurePlacements([image], composed.type)[0];
        return { key: `f${index + 1}`, data: `data:image/png;base64,${data}`, ...placement };
    }).filter(Boolean);
    const title = String(text ?? '').replace(/【(?:答案|详解|解析|分析)】[\s\S]*$/, '').replace(/\s+/g, ' ').trim().slice(0, 80) || '图片草稿';
    const created = await fetch(`${origin}/physics-bank-v2/intake/drafts`, {
        method: 'POST', headers,
        body: JSON.stringify({
            source: source ?? { kind: 'file', name },
            title,
            tex: composed.tex,
            meta: {
                board: '高中物理',
                type: composed.type === 'calculation' ? '计算题' : '选择题',
                source: name,
                answer: '',
                analysis: '',
                tags: [],
                track: '',
                stage: '',
                difficulty: null,
                kind: '',
                review: '',
                note: ''
            },
            figures
        })
    });
    const saved = await created.json().catch(() => ({}));
    if (!created.ok || saved.ok !== true || !saved.draft?.id) throw new Error(saved.message || '草稿创建失败');
    return { id: saved.draft.id, title, tex: saved.draft.tex ?? composed.tex };
}
