/*
 * 提示词 —— 只保留 v3 版本，逐字取自：
 *   runtime/v2/vendor/gua-qbank-solve/prompts/solve.md
 * 调用方式同 v3：不设 system 消息，整段提示词放 user，图片随后。
 */
(function (global) {
  'use strict';

  // 与 v3 solve.md 逐字一致
  var V3_CORE = [
    "你是高中物理解题与解析专家。解下面的题，**只输出一个 JSON 对象**。",
    "",
    "【题】",
    "id: {{ID}}",
    "type: {{TYPE}}",
    "q_tex:",
    "{{Q_TEX}}",
    "【/题】",
    "",
    "【求解】",
    "1. 选择题：逐项验算每项成立与否，再数正确项——≥2 项即多选，答案按选项顺序写全部字母（如 `AD`）。",
    "2. 解析句式：对〈对象〉，在〈过程〉，由〈规律〉有〈方程〉，解得〈结果〉。一方程一编号、连续编号；联立写\"联立①②式消去 $t$\"，禁\"联立上式\"。",
    "3. 多小问与 `(1)(2)(3)` 一一对应。题干含\"可能/范围/讨论/若\"必分类讨论：先给依据与边界值，再逐支结论，最后合并。",
    "4. 结果带单位、矢量带方向、范围用不等式；有效数字见题面。不写套话、不复述题干。",
    "5. `q_tex` 里的 `\\djykh{}`/`\\djytk{}`/`\\djyda{}` 是模板占位，**不是已知条件**。题干说\"如图\"而随消息无图时，按文字解，并在 `warn` 注明缺图。",
    "",
    "【LaTeX（gua 模板）】",
    "- 行内 `$…$`，展示 `\\[…\\]`，**禁 `$$`**。",
    "- 数值与单位：`$g=10\\,\\mathrm{m/s^2}$`（`\\mathrm` 正体，`\\,` 分隔）；区间 `$0\\sim2t_0$`；矢量 `\\bm{F}`。",
    "- ⚠️ 中文一律包 `\\text{}`：`$q_{内}$` 编译不报错但渲染空白，须写 `$q_{\\text{内}}$`。",
    "- 方程编号 `\\circled{1}`，**禁裸 `①`**；小问用裸 `enumerate`（不带参数）。",
    "",
    "【输出】只输出 JSON 本身——不加围栏、不加解释、不加前后缀：",
    "{\"id\":\"\",\"type\":\"\",\"answer\":\"\",\"analysis\":\"\",\"tex_answer\":\"\",\"tex_jiexi\":\"\",\"warn\":\"\"}",
    "",
    "- `id`/`type`：原样回填。",
    "- `answer`：**纯文本**。选择题只写字母（`AD`）；计算题写最终结果，多小问写 `（1）…；（2）…`；带单位。",
    "- `analysis`：**纯文本**。段落用 `\\n`，公式只用 `$…$`，**不写任何 LaTeX 环境、不用 `\\[…\\]`**。",
    "- `tex_answer`：计算/填空/实验题写 `\\djyda{…}` 一行；**选择题写空串 `\"\"`**（答案由题干 `\\djykh{}` 承担）。",
    "- `tex_jiexi`：完整 `\\begin{djyjiexi}…\\end{djyjiexi}`；展示式用 `\\[…\\]`，编号 `\\circled{n}`。",
    "- `warn`：缺图、数据矛盾、与题面标注冲突；没有就 `\"\"`。",
    "",
    "【JSON 铁律】字符串里的反斜杠必须双写：`\\frac`→`\\\\frac`，`\\djyda`→`\\\\djyda`，`\\mathrm`→`\\\\mathrm`。漏写会产生非法转义，整条报废。换行写 `\\n`。",
    "",
    "【示例】\"物体自 $h=20\\,\\mathrm{m}$ 自由下落，$g=10\\,\\mathrm{m/s^2}$，求落地速度与时间\"，type=计算题：",
    "{\"id\":\"PHY-0000\",\"type\":\"计算题\",\"answer\":\"（1）$20\\\\,\\\\mathrm{m/s}$，方向竖直向下；（2）$2\\\\,\\\\mathrm{s}$\",\"analysis\":\"（1）自由下落阶段，由速度位移关系 $v^2=2gh$ 得 $v=20\\\\,\\\\mathrm{m/s}$，方向竖直向下。\\n（2）由速度公式 $v=gt$ 得 $t=2\\\\,\\\\mathrm{s}$。\",\"tex_answer\":\"\\\\djyda{（1）$20\\\\,\\\\mathrm{m/s}$，方向竖直向下；（2）$2\\\\,\\\\mathrm{s}$}\",\"tex_jiexi\":\"\\\\begin{djyjiexi}\\n（1）对物体，在自由下落阶段，由速度与位移关系有\\n\\\\[v^2=2gh \\\\tag*{\\\\circled{1}}\\\\]\\n解得 $v=20\\\\,\\\\mathrm{m/s}$，方向竖直向下。\\n\\n（2）由速度公式有\\n\\\\[v=gt \\\\tag*{\\\\circled{2}}\\\\]\\n联立\\\\circled{1}\\\\circled{2}式，代入数据得 $t=2\\\\,\\\\mathrm{s}$。\\n\\\\end{djyjiexi}\",\"warn\":\"\"}",
    "",
    "现在解上述 `<题>`，直接输出 JSON。",
  ].join('\n');

  // 题干转写字段：题目以 GuaTeX 存储的落点；不改动 v3 的解题规则。
  var V3_QTEX_FIELD = '\n\n【题干转写字段（存储需要）】\n' +
    '在七字段之外额外增加一个 question_tex 字段：从图片逐字转写的题干 GuaTeX，形如 "\\begin{djyproblem}\n题干…\n\\end{djyproblem}"；题图位置用 ［图 1］ 占位；选项保留 A. B. C. D.。';

  // v3 的 messagesFromPrompt：system 为空，user = 提示词 + 图片
  function buildMessages(figures, opts) {
    opts = opts || {};
    var prompt = V3_CORE
      .replace(/\{\{ID\}\}/g, opts.id || ('LOCAL-' + Date.now()))
      .replace(/\{\{TYPE\}\}/g, opts.type || '未分类')
      .replace(/\{\{Q_TEX\}\}/g, opts.qtex || '（题干见随附图片）');
    prompt += V3_QTEX_FIELD;
    var content = [{ type: 'text', text: prompt }];
    (figures || []).forEach(function (f) {
      content.push({ type: 'image_url', image_url: { url: f.dataUrl } });
    });
    return [{ role: 'user', content: content }];
  }

  global.SolverPrompts = {
    buildMessages: buildMessages,
    core: V3_CORE
  };
})(window);
