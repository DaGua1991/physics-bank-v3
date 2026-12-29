'use strict';

/**
 * 用户（dongjy）手写 TikZ 的**自定义词汇表**。
 *
 * 为什么必须有这个文件：用户的讲义类文件（`cls/daguabook.cls` 等）里定义了一套
 * 自己的颜色、样式别名和 `pic` 元件，正文章节全靠它们画图。本插件的编译环境
 * 只有通用导言区，**不认识这些名字**：
 *
 *     ✗ tikz 不认识的选项 "/tikz/axis"
 *     ✗ tikz 不认识的选项 "/tikz/pics/qiang"
 *
 * 所以这里把那一套**按原定义复刻**过来：装上之后，用户手写的代码可以**原样编译**，
 * 模型也能被要求照着用户自己的习惯写（而不是写"教科书式"的通用 TikZ）。
 *
 * 数据来源（从用户的类文件里逐条抄下来的，未做改动）：
 *   cls/daguabook.cls  第 156–160 行（颜色）、338–345 行（库与样式）、
 *                      348–425 行（global scale 与 8 个 pic）
 *
 * 统计依据（710 个 tikzpicture 环境）：`\draw` 3738 次、`\node` 387、
 * `\fill` 379、`\pic` 152、`\shade` 148、`\coordinate` 134、`\foreach` 72。
 * pic 实际使用：qiang 159、jiedi 35、tanhuang 24。
 * 颜色实际使用：djycyan 182、djyred 80、djypurple 33、djymidnight 10。
 */

/** 用户的调色板（RGB 值与类文件完全一致）。 */
const COLORS = [
    ['djywhite', '236,240,241'],
    ['djycyan', '41,127,184'],
    ['djyred', '232,76,61'],
    ['djymidnight', '45,62,80'],
    ['djypurple', '141,68,173']
];

/**
 * 样式别名（类文件里的 `\tikzstyle`）。
 *
 * 注意 `axis` 是最常用的一个（118 次）：它是 `[-stealth,thick]`，
 * 专给坐标轴/带箭头线用。
 */
/** 每项是 [名字, 选项串]。 */
const STYLES = [
    ['tc', 'pattern=north east lines'],
    ['mline', 'very thick,djycyan'],
    ['rline', 'very thick,dashed,djymidnight'],
    ['axis', '-stealth,thick']
];

/**
 * 用户自定义的**数学/单位宏**（讲义正文里最常用的一批）。
 *
 * 实测（710 个 tikzpicture 环境）：类文件一共自定义了 38 个宏，但**只有 11 个
 * 出现在图里** —— 所以只复刻这些，别的（章节标题、图注之类）与画图无关。
 * 图内使用次数：`\bm` 218、`\md` 49、`\dw` 25、`\degree` 11、`\djyRoman` 8、
 * `\K` 5、`\oC` 5、`\me` 3、`\mi` 2、`\ptr` 1。
 *
 * 定义逐字抄自 `cls/daguabook.cls`（未做改动），参数个数也保持一致。
 */
const MACROS = [
    ['bm', 1, '\\newcommand{\\bm}[1]{\\boldsymbol{#1}}'],
    ['md', 0, '\\newcommand{\\md}{\\mathrm{d}}'],
    ['dw', 1, '\\newcommand{\\dw}[1]{\\,{\\mathrm{#1}}}'],
    ['degree', 0, '\\newcommand{\\degree}{^\\circ}'],
    ['djyRoman', 1, '\\newcommand{\\djyRoman}[1]{\\uppercase\\expandafter{\\romannumeral#1}}'],
    ['K', 0, '\\newcommand{\\K}{\\,{\\mathrm{K}}}'],
    ['oC', 0, '\\newcommand{\\oC}{\\,{\\mathrm{^\\circ C}}}'],
    ['me', 0, '\\newcommand{\\me}{\\mathrm{e}}'],
    ['mi', 0, '\\newcommand{\\mi}{\\mathrm{i}}'],
    ['ptr', 0, '\\newcommand{\\ptr}{p_\\mathrm{tr}}']
];

/** 这些宏依赖的包（`\bm` 用了 `\boldsymbol`，来自 amsmath）。 */
const PACKAGES = ['amsmath'];

/**
 * 8 个 `pic` 元件（物理图的常见构件）。
 *
 * 参数都按"长度/宽度"传入，例如 `\pic at (0,0) {qiang=4};` 画一面宽 4 的墙。
 * 每个 pic 都定义 `-left` / `-right` 命名坐标，方便用 `(名字-left)` 接线 ——
 * 这是用户自己的约定，保持原样。
 */
const PICS = [
    ['tanhuang', String.raw`% 弹簧。用法：\pic [xscale=-1,rotate=90,name=pr] {tanhuang=1}
		\coordinate (-left) at (0,0);
		\coordinate (-center) at ($ (0,0)!0.5!(#1,0) $);
		\coordinate (-right) at ($(#1,0)$);
		\foreach \x in {0.2,0.4,...,#1}{
			\draw[xshift=-0.2cm] (\x,0)--++(0.05,-0.1)--++(0.1,0.2)--++(0.05,-0.1);
		}`],
    ['qiang', String.raw`% 墙面（带斜阴影线）。用法：\pic at (0,0) {qiang=4}
		\coordinate (-left) at (0,0);
		\coordinate (-right) at (#1,0);
		\draw (0,0) -- (#1,0);
		\fill[pattern=north east lines] (0,0) rectangle (#1,-0.1);`],
    ['jiedi', String.raw`% 接地符号。用法：\pic at (0,0) {jiedi}
		\coordinate (-left) at (0,0);
		\draw (0,0)--++(0,-0.4) ++(-0.2,0) --++(0.4,0) ++(-0.1,-0.1) --++(-0.2,0);`],
    ['kaiguan', String.raw`% 开关。用法：\pic at (0,0) {kaiguan}
		\coordinate (-left) at (0,0);
		\coordinate (-right) at (0.8,0);
		\fill [white] (0,-0.1) rectangle ++(0.8,0.2);
		\draw (0,0) -- ++(0.15,0) ++(0.05,0) circle(0.05) ++(20:0.05) -- (0.6,0.15) ++(0,-0.15)--++(0.2,0);`],
    ['dianyuan', String.raw`% 电源。用法：\pic at (0,0) {dianyuan}
		\coordinate (-left) at (0,0);
		\coordinate (-right) at (0.5,0);
		\fill [white] (0.2,-0.2) rectangle (0.3,0.2);
		\draw (0,0) -- (0.2,0) (0.2,0.1) -- (0.2,-0.1) (0.3,0.2) -- (0.3,-0.2) (0.3,0) -- (0.5,0);`],
    ['Bin', String.raw`% 接线端（进）。用法：\pic at (0,0) {Bin}
		\draw (0,0) ++(45:0.15) -- ++(-135:0.3) (0,0) ++(135:0.15) --++(-45:0.3);`],
    ['Bout', String.raw`% 接线端（出）。用法：\pic at (0,0) {Bout}
		\fill (0,0) circle(1.5pt);`],
    ['dianzu', String.raw`% 电阻。用法：\pic at (0,0) {dianzu}
		\coordinate (-left) at (0,0);
		\coordinate (-right) at (0.8,0);
		\draw [fill=white] (0,0) -- (0.15,0) (0.15,0.1) rectangle (0.65,-0.1) (0.65,0) -- (0.8,0);`]
];

/**
 * 拼出可追加到导言区的定义块。
 *
 * @param options.compact 为 true 时去掉注释（省一点编译开销）。
 * @returns {string} 一段可直接塞进 preamble 的 LaTeX。
 */
function buildVocabulary(options = {}) {
    const lines = [];
    // 颜色
    for (const [name, rgb] of COLORS) {
        lines.push(`\\definecolor{${name}}{RGB}{${rgb}}`);
    }
    // 自定义文本宏 + 它们依赖的包
    // 宏依赖的包 + 宏定义
    for (const pkg of PACKAGES) {
        lines.push(`\\usepackage{${pkg}}`);
    }
    for (const [, , definition] of MACROS) {
        lines.push(definition);
    }
    // 箭头风格与样式别名。
    // 用户用 `>=stealth`（老写法）；我们默认 `>=Stealth`（arrows.meta 的写法）。
    // 两者同时存在会冲突，所以这里只在用户代码确实用到这些别名时才启用 ——
    // 由调用方（doc.cjs）决定是否追加，见 needsVocabulary()。
    lines.push('\\tikzset{>=stealth}');
    for (const [name, body] of STYLES) {
        lines.push(`\\tikzstyle{${name}} = [${body}]`);
    }
    // pic 元件
    for (const [name, body] of PICS) {
        if (options.compact === true) {
            lines.push(`\\tikzset{${name}/.pic={${body.replace(/^\s*%.*$/gm, '').trim()}}}`);
        } else {
            lines.push(`\\tikzset{${name}/.pic={${body}}}`);
        }
    }
    return lines.join('\n');
}

/** 颜色名（供提示词使用）。 */
const COLOR_NAMES = COLORS.map(([name]) => name);
/** 样式别名（供提示词使用）。 */
const STYLE_NAMES = STYLES.map(([name]) => name);
/** pic 名字（供提示词使用）。 */
const PIC_NAMES = PICS.map(([name]) => name);
/** 自定义文本宏名（供提示词与检测使用）。 */
const MACRO_NAMES = MACROS.map(([name]) => name);

/**
 * 判断一段代码是否用到了用户的自定义词汇。
 *
 * 用途：只在真的用到时才注入定义 —— 不用的话保持通用导言区，
 * 避免 `>=stealth` 之类的设置影响普通图。
 *
 * @param code 源码。
 * @returns {boolean}
 */
function needsVocabulary(code) {
    const text = typeof code === 'string' ? code : '';
    if (text === '') return false;
    for (const name of COLOR_NAMES) {
        if (text.includes(name)) return true;
    }
    // 样式别名以选项形式出现：[axis]、[mline,...]
    for (const name of STYLE_NAMES) {
        if (new RegExp(`\\[\\s*${name}\\b`).test(text)) return true;
    }
    // 自定义文本宏
    for (const name of MACRO_NAMES) {
        if (new RegExp(`\\\\${name}\\b`).test(text)) return true;
    }
    // 数学粗体：`\bm`（用户自定义，正文 4463 次）与直接写的 `\boldsymbol`
    // （用户有些图直接用它，900 次）都要能触发 —— 它们都依赖 amsmath。
    // 只检测 `\bm` 会漏掉 `\boldsymbol`，实测就是这么漏掉一个图的。
    if (/\\(?:bm|boldsymbol)\b/.test(text)) return true;
    // pic：\pic ... {qiang=...}
    if (/\\pic\b/.test(text)) return true;
    for (const name of PIC_NAMES) {
        if (new RegExp(`\\{${name}\\b`).test(text)) return true;
    }
    return false;
}

module.exports = {
    MACROS,
    PACKAGES,
    MACRO_NAMES,
    COLORS,
    STYLES,
    PICS,
    COLOR_NAMES,
    STYLE_NAMES,
    PIC_NAMES,
    buildVocabulary,
    needsVocabulary
};
