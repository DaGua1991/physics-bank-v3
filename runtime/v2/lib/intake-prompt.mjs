/**
 * 统一识别提示词（intake-recognize-v2）。
 *
 * 唯一真源：selection（框选文字）/ image_full（整图全识别）/ pdf_full（整册 PDF 全识别）
 * 共用同一套固定规则与返回 schema；场景差异只放在附加段落里。
 * 浏览器不再持有提示词，前端只传输入与 solveMissingAnswer 开关。
 */
import path from 'node:path';

export const PROMPT_VERSION = 'intake-recognize-v2';
export const SCHEMA_VERSION = 1;
export const MODES = ['selection', 'image_full', 'pdf_full'];
export const QUESTION_TYPES = ['选择题', '实验题', '计算题'];
export const FIGURE_ROLES = ['stem', 'option', 'experiment', 'data', 'answer', 'unknown'];

function jsonExample() {
    return `{
  "schemaVersion": 1,
  "mode": "pdf_full",
  "problems": [
    {
      "id": "p1",
      "title": "第1题",
      "type": "选择题",
      "qtex": "\\\\begin{djyproblem}\\n题干文字，必要时使用 $...$ 与 \\\\dfrac{}{}。\\\\djykh{答案}\\n\\n\\\\begin{center}\\n{{fig:f1}}\\n\\\\end{center}\\n\\n\\\\djyxx{选项A内容}{选项B内容}{选项C内容}{选项D内容}\\n\\\\end{djyproblem}",
      "answer": "答案原文，源文没有则 null",
      "analysis": "解析原文，源文没有则 null",
      "solvedByAI": false,
      "confidence": 0.92,
      "warnings": []
    }
  ],
  "figures": [
    {
      "id": "f1",
      "problemId": "p1",
      "ref": "fig-001",
      "role": "stem",
      "slot": null,
      "page": 1,
      "bbox": [0.12, 0.32, 0.48, 0.55],
      "widthRatio": 0.42,
      "confidence": 0.9,
      "reason": "题干描述与该图对应"
    }
  ],
  "pageMap": [{ "page": 1, "problemIds": ["p1"] }],
  "unreadable": [],
  "warnings": []
}`;
}

export function buildSystemPrompt({ solveMissingAnswer = false } = {}) {
    const answerRule = solveMissingAnswer
        ? `- 源文有答案/解析：逐字提取、原样写入（不得重解或改写），solvedByAI=false。
- 源文没有答案：允许由你直接解答，必须给出完整答案与必要解析，solvedByAI=true；有答案的题仍不得编造。`
        : `- 源文有答案/解析：逐字提取、原样写入，solvedByAI=false。
- 源文没有答案/解析：answer 与 analysis 必须为 null，qtex 中不得出现 \\djykh、\\djyda 或 djyjiexi 环境，solvedByAI=false；绝不自行求解或编造。`;

    return `你是高中物理题库的统一识别引擎（${PROMPT_VERSION}）。读取输入图片/页面，逐题识别物理题，只输出一个严格合法的 JSON 对象，供服务端确定性装配入库。不要输出解释、Markdown 代码围栏或 JSON 以外的任何文字。

【硬约束】
1. 只输出 JSON；顶层字段固定为 schemaVersion / mode / problems / figures / pageMap / unreadable / warnings。无内容的数组用 []，无答案/解析用 null。不得使用 NaN、注释或尾逗号。
2. type 只能是 ${QUESTION_TYPES.map((t) => `"${t}"`).join(' / ')} 或 null（证据不足填 null）；严禁输出“填空题、解答题、单选题、多选题、未知”等其他取值。判定口径：
   - 选择题：有 A/B/C/D（或更多）选项的题（含单选、多选、选项本身为图片的题）；
   - 实验题：实验探究/测量仪器/读数/操作步骤类题；或源文为“选择+填空混合”；或仅填空但具备至少 2 个空/小问、实验器材、步骤、数据记录等明显特征（原“填空题”中有上述特征的归入实验题，严禁输出“填空题”）；
   - 计算题：以列式推导、代入计算为主的题（含原“解答题/计算题”）。
3. role 只能是 ${FIGURE_ROLES.map((r) => `"${r}"`).join(' / ')}；slot 仅 role=option 时为 "A"～"D"，其他必须为 null。
4. 逐字保真：不改变题意、不补条件、不计算或自行解题、不猜测、不打乱题号。源文疑似笔误照录并写入 warnings；个别看不清的字写 □；整块不可读写入 unreadable。忽略页眉页脚、姓名考号、得分框、栏目说明、页码、水印和无关装饰。
5. 答案与解析按源文提取（去掉“答案/解析：”这类引导词本身）：answer 与 analysis 是纯文本字符串（内部可含 LaTeX）；选择题的实际答案（如 A/AC）写进 answer 字段，qtex 只写 \\djykh{答案} 占位；非选择题的答案/解析按第 8 条写进 \\djyda / djyjiexi。
${answerRule}
6. 题图（仅 image_full / pdf_full 需要配对）：
   - 最终版式只由服务端按本地脚本实测落地；模型禁止在 qtex 中写 \\includegraphics、图片文件名、宽度或 TikZ，只写占位符 {{fig:<figures[].id>}}。
   - 每张作为题干/选项/实验/数据图使用的图，必须在 figures[] 中有一条记录，并在所属题的 qtex 中用对应占位符引用且只引用一次；角色 answer（答案/解析配图）或 unknown 不进题区，不要写占位符。
   - PDF 有本地候选图时，ref 必须使用候选 id（如 fig-001），bbox/page 默认与候选一致；若你确认候选框与实际图明显不符，仍用该候选 id 并给出你判断的更正 bbox（与候选明显不一致时服务端按你的 bbox 重新裁切）。没有候选可用时才写 ref:"page" 并提供归一化 bbox。整图用 ref:"source" + 归一化 bbox。绝不引用不存在的 ref。
   - bbox 用 [x0,y0,x1,y1]，0～1，左上为原点，x0<x1 且 y0<y1；widthRatio 为图宽占页面/正文宽的比例 0～1（仅作配对参考，最终宽度由本地实测，不要写 \\includegraphics 宽度）。
   - 低置信（<0.6）或无法确定归属的图仍要给出条目，但如实填低 confidence 与 reason；不要按数量顺序硬配。
7. 选择题：题干末尾必须写 \\djykh{答案}（固定占位，无论源文是否带答案、是否允许 AI 解答；\\djykh 自带青框括号，外侧严禁再写（ ）/（　　）/( ) 等空括号，也不要把真答案写进 \\djykh；真实答案如 A / AC 写进 answer 字段）。\\djykh{答案} 之后到 \\djyxx / 图 / 选项之间必须空一行。恰好 4 个选项用 \\djyxx{选项A内容}{选项B内容}{选项C内容}{选项D内容}（每个参数只写选项内容，不带 A./B. 前缀）；3 个或 5 个选项按源文手写选项布局（如 \\noindent\\textbf{A.}~$...$\\qquad \\textbf{B.}~$...$），不要用 \\djyxx。
8. 非选择题答案：实验题 / 计算题如有答案，用 \\djyda{...} 放在题干、小问和题图之后、\\end{djyproblem} 之前；解析放 \\djyda 之后的 \\begin{djyjiexi}...\\end{djyjiexi}。没有答案时按第 5 条，不写 \\djyda / djyjiexi。
9. GuaTeX 源码规范（与 gua-learningplan-organizer 的 template_conventions.md / custom_commands.md 严格对齐）：
   - 每个问题的 qtex 只写一个 \\begin{djyproblem}[可选短来源] ... \\end{djyproblem} 环境；禁止 \\documentclass、\\begin{document}、\\maketitle、\\section；短来源标签（如（10分）NC302T-… / （2026·浙江·高考真题））只放环境可选参数 [ ]，不要写 \\quad{} 前缀，题干写环境首行。
   - 行内公式 $...$，独立公式 \\[...\\]；分数一律 \\dfrac；乘除号必须进数学模式（$\\times$ / $\\div$），禁止裸 × / ÷；矢量一律 \\bm{F}（不用 \\vec / \\overrightarrow）；单位优先 \\dw{...}（如 \\dw{m/s^2}）或 \\,\\mathrm{...}，温度 \\oC，角度 $30^{\\circ}$；带圈数字 ①②③→\\circled{1}；罗马数字 Ⅰ/Ⅱ→\\djyRoman{1}/\\djyRoman{2}。
   - 小问用裸 \\begin{enumerate}\\item ...\\end{enumerate}，禁止 [label=...]、[start=...] 等可选参数，禁止嵌套 enumerate。
   - 填空横线（源文“____”）统一写成 \\djytk{答案}（固定占位，自带下划线；绝不写真答案，也不要写空 \\djytk{}、连续下划线或两侧加括号）；\\djytk 必须落在文本模式，前后数学内容各自用 $...$ 闭合，例如 $g=$\\djytk{答案}$\\,\\mathrm{m/s^2}$、$T=$\\djytk{答案}$\\,\\mathrm{s}$。
   - 题干正文中本来就有的字面空括号（不是选择题结尾作答括号）写成 （~~）；选择题题干结尾的作答括号必须且只能写 \\djykh{答案}，绝不能写成 （~~）/（　　）/（ ）。
   - 中文标点照原文，字母数字用半角；不要输出“一、解答题”等栏目名。
10. 图与占位（图位由题型决定，不看源 PDF 版式）：
   - 选择题题干配图（非选项图）→ \\begin{center}...\\end{center} 放在题干后、\\djykh{答案} 之后；选项图直接作为 \\djyxx 的四个参数（每个参数 = {占位符}），禁止 tabular / minipage 手工排版。
   - 实验 / 测量题配图（装置图、数据图、读数图等，含选择+填空混合）→ \\begin{center}...\\end{center} 放在源文自然位置（装置图在步骤后、数据图在对应小问附近），不要统一挪到题末，不要 flushright。
   - 计算 / 解答题配图 → 放在题目最后、所有小问结束后，用 \\begin{flushright}...\\end{flushright}；题末顺序固定为：图 → \\djyda → djyjiexi → \\end{djyproblem}；无图时不要输出空环境。
   - 图只用占位符 {{fig:<figures[].id>}}，禁止 \\includegraphics、图片文件名、宽度或 TikZ（服务端按本地实测替换并排版）。
11. qtex 边界：每个 problem 的 qtex 必须是一个完整的 \\begin{djyproblem} ... \\end{djyproblem} 代码块（开始后换行写内容；可选参数留空不写），不得包含 \\documentclass、\\begin{document}、\\maketitle 等文档壳；标题/题型放 title/type 字段。服务端会再校验、替换图占位并整理格式。

【返回 JSON 结构示例（仅示意结构，内容不要照抄）】
${jsonExample()}`;
}

function modeSection(mode, ctx) {
    if (mode === 'selection') {
        const localCount = Array.isArray(ctx.localFigures) ? ctx.localFigures.length : 0;
        return `【场景：selection · 整页框选识别】
- 输入是同一道题（或用户框选的一段题目）的 1 张或多张局部截图，按提供顺序合并为同一题；只有选区内确实含有完整多题时才拆成多个 problem。
- 只转写选区内的内容，不补选区外的题干、选项或图注。多张图按顺序视作同一题。
- 题图由本地框选图按选区角色挂接，本场景不做模型图-题配对：服务端不会新增裁图，也不会让模型判断图属于哪题；figures 必须为 []，不要输出 includegraphics 或文件名。
${localCount > 0
        ? `- 本任务已提供【本地框选图清单】（共 ${localCount} 张，调用方已确定它们的 id / role / slot）：请在 qtex 对应位置写占位符 {{fig:<清单中的 id>}}，每个 id 只引用一次；role=option 的图按 slot 放进选项（4 个选项图写成 \\djyxx{{{fig:lf-a}}}{{{fig:lf-b}}}{{{fig:lf-c}}}{{{fig:lf-d}}}，即每个参数 = 花括号包住占位符 {{fig:<id>}}）；role=stem/experiment/data 的图放在题面相应位置。不要编造清单外的 id。`
        : '- 本任务未提供本地框选图清单：qtex 中不得出现 {{fig:...}} 占位符。'}
- pageMap 可为 []。`;
    }
    if (mode === 'image_full') {
        const hasCandidates = Array.isArray(ctx.candidates) && ctx.candidates.length > 0;
        return `【场景：image_full · 整张图片全部识别】
- 输入 1 张完整图片（截图/拍照/整页图，已由本地预处理/倾斜矫正），可能含 0～N 道题；按题号顺序识别全部题目，不漏不重；分栏按题号顺序重组，不按视觉行顺序拼接。
${ctx.candidateSheet ? '- 题图确认：本地候选裁图已拼成一张【候选图拼版】单独附后（与源图分开），请按拼版图上的标注 id 确认题图/选项图归属；不要把拼版图当作源图。\n' : ''}${hasCandidates
        ? `- 本任务已提供【本地候选图清单】（由现有脚本 layout_probe.py 从整图检测，共 ${ctx.candidates.length} 张）：配对的题图/选项图在 figures[] 中用候选 id（如 fig-001）作为 ref，page 写 1，bbox 抄候选 bbox_norm；最终裁切以本地候选坐标为准。不要引用清单外的候选 id。只有候选未覆盖的题图才用 ref:"source" + 归一化 bbox。`
        : '- 按源图配对所有题图：figures[].ref 固定写 "source"；bbox 相对整张源图归一化（0～1，左上原点），服务端会从源图本地裁切。'}
- 图中没有题图时 figures 返回 []，不要凭空造图；图片整体即题图时也需给出对应位置（候选 id 或 source+bbox）。
- 选项本身是图片时：每个选项图按 A/B/C/D 分别给一条 figure（role=option、slot=A/B/C/D），并在 qtex 的 \djyxx 四个参数中按 A→B→C→D 顺序各写一个占位符（如 \djyxx{{{fig:f2}}}{{{fig:f3}}}{{{fig:f4}}}{{{fig:f5}}}）；不要把选项图转写成文字。`;
    }
    return `【场景：pdf_full · 整份 PDF 全部识别】
- 输入是同一份 PDF 按页渲染的整页图片（按 page 1..N 顺序）；逐页识别全部题目，建立完整 pageMap（每页登记其题目 id，空页写 []）；禁止跳页或把下一节混进来。
${ctx.candidateSheet ? '- 题图确认：本地候选裁图已拼成一张【候选图拼版】附在整页图之后，请按拼版图上的标注 id 确认题图/选项图/答案图归属；不要把拼版图当作页面。\n' : ''}- 跨页连续同一题合并为一个 problem；跨页的小问/选项并入同一题，不拆成多题。
- 题图配对优先使用本地脚本给出的候选图：ref 用候选 id（如 fig-001），page 与候选一致，bbox 用候选在页内的归一化坐标；只有候选列表为空或确实有候选未覆盖的题图时，才可用 ref:"page" + 归一化 bbox。不要引用不存在的候选 id，也不要把整页图片当题图。
- 候选图可能包含答案/解析里的配图或装饰图：用 role:"answer"/"unknown" 标出且不要写占位符；题图必须在 qtex 中按题面顺序用 {{fig:<id>}} 引用。`;
}

/**
 * 生成模型消息。
 * @param {object} input
 * @param {'selection'|'image_full'|'pdf_full'} input.mode
 * @param {string} [input.sourceName]
 * @param {{label?: string, dataUrl: string}[]} [input.images] 按展示顺序附带的图片
 * @param {{id:string,page:number,width_cm?:number}[]} [input.candidates] PDF 本地候选题图（pdf_figures 输出）
 * @param {number} [input.pageCount]
 * @param {boolean} [input.solveMissingAnswer]
 * @param {string} [input.sourceLabel]
 */
export function buildMessages({
    mode,
    sourceName = 'source',
    images = [],
    candidates = [],
    localFigures = [],
    pageCount = 0,
    solveMissingAnswer = false,
    sourceLabel = '',
    candidateSheet = null
} = {}) {
    if (!MODES.includes(mode)) throw new Error(`不支持的识别场景：${mode}`);
    const system = buildSystemPrompt({ solveMissingAnswer });
    const sections = [];

    sections.push(`【任务输入】
识别场景：${mode}
来源：${sourceName}${sourceLabel ? `（${sourceLabel}）` : ''}${pageCount ? `\n页数：${pageCount}` : ''}
solveMissingAnswer：${solveMissingAnswer ? 'true（仅对源文缺答案的题允许 AI 直接解答）' : 'false（源文无答案时不得解答，answer/analysis 返回 null 且 qtex 不含答案/解析）'}
请严格按系统规则输出唯一 JSON。`);

    sections.push(modeSection(mode, { sourceName, pageCount, solveMissingAnswer, localFigures, candidates, candidateSheet }));

    if (mode === 'selection' && Array.isArray(localFigures) && localFigures.length > 0) {
        const lines = localFigures.map((f) => `${f.id}  role=${f.role || 'stem'}${f.slot ? `  slot=${f.slot}` : ''}`);
        sections.push(`【本地框选图清单】（调用方已裁好并确定 id / role / slot，共 ${localFigures.length} 张；不要重新配对，只按给定 id 写 {{fig:<id>}} 占位）
${lines.join('\n')}`);
    }

    if ((mode === 'pdf_full' || mode === 'image_full') && Array.isArray(candidates) && candidates.length > 0) {
        const lines = candidates.map((c) => `${c.id}  page=${c.page}${Number.isFinite(Number(c.width_cm)) ? `  width_cm=${c.width_cm}` : ''}${Array.isArray(c.bbox_norm) ? `  bbox_norm=[${c.bbox_norm.join(', ')}]` : ''}`);
        const sourceTool = mode === 'pdf_full' ? 'pdf_figures.py 从 PDF 提取' : 'layout_probe.py 从整图检测';
        sections.push(`【本地候选图清单】（由现有脚本 ${sourceTool}，共 ${candidates.length} 张）
${lines.join('\n')}
${candidateSheet
        ? `候选裁图已按清单顺序**拼成一张【候选图拼版】附件**（行优先、按 ${candidateSheet.cols} 列排布，每格左上角标注“文件名 宽x高”，文件名去 .png 即候选 id）。请对照这一张拼版图确认题图/选项图/答案图归属，不要要求逐张查看候选。
`
        : '候选裁图已按清单顺序逐张附上，仅作判断参考。\n'}要求：配对的题图/选项图在 figures[] 中用对应候选 id 作为 ref，并在 qtex 中写 {{fig:<figures[].id>}}；figures[].page 与 bbox 直接抄写候选的 page 与 bbox_norm；若确认候选框明显不准（裁掉或多切内容），可给更正后的 bbox（与候选不一致时服务端按你的 bbox 重新裁切）；widthRatio 可参考 width_cm/15.6 估算；答案/解析配图或水印装饰用 role=answer/unknown，不写占位符。拼版图本身是候选索引，不是题图/页面，不得把它当作 ref。`);
    } else if (mode === 'pdf_full') {
        sections.push('【本地候选题图清单】无（pdf_figures.py 未提取到内嵌图）；如题面确有插图，用 ref:"page" + 归一化 bbox 标注。');
    } else if (mode === 'image_full') {
        sections.push('【本地候选题图清单】无（layout_probe.py 未检测到插图）；如题面确有插图，用 ref:"source" + 归一化 bbox 标注。');
    } else {
        sections.push('【题图说明】本场景不做模型图-题配对，figures 必须为 []。');
    }

    const content = [{ type: 'text', text: sections.join('\n\n') }];
    for (const image of images) {
        if (!image || typeof image.dataUrl !== 'string' || image.dataUrl === '') continue;
        if (image.label) content.push({ type: 'text', text: `图片：${image.label}` });
        content.push({ type: 'image_url', image_url: { url: image.dataUrl } });
    }
    return [
        { role: 'system', content: system },
        { role: 'user', content }
    ];
}

/** 解析失败时的一次性修复提示（仅要求重新输出合法 JSON，不重新识别图片）。 */
export function buildRepairMessages({ rawText = '', error = '' } = {}) {
    return [
        { role: 'system', content: `你是 JSON 修复器。只输出一个严格合法的 JSON 对象，不要输出解释或代码围栏。不得改变已识别内容的事实与字段含义，只修正语法。` },
        {
            role: 'user',
            content: `下面是一次识别结果，但 JSON 解析失败（${String(error).slice(0, 300)}）。请修复为合法 JSON 并原样保留所有字段与字符串内容（LaTeX 反斜杠按 JSON 规则双写转义）：\n\n${String(rawText).slice(0, 40000)}`
        }
    ];
}

export function promptMeta() {
    return { version: PROMPT_VERSION, schemaVersion: SCHEMA_VERSION, modes: MODES };
}
