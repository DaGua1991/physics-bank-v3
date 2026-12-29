'use strict';

/**
 * 导出设置面板：模式、分辨率、格式、纸张拼接参数、输出目录、命名。
 *
 * 只管「显示 + 冒泡」：任何改动都通过 onChange(补丁) 交回上层，参数校验与
 * 请求体构造在 state.cjs 里统一做。
 */

const React = require('react');
const state = require('./state.cjs');
const icons = require('./icons.cjs');

const h = React.createElement;

/** 模式图标。 */
const MODE_ICONS = {
    pages: icons.PagesIcon,
    long: icons.LongIcon,
    sheet2: icons.Sheet2Icon,
    sheet4: icons.Sheet4Icon
};

/**
 * 一行「标签 + 控件」。
 * @param props 见下方。
 */
function Row(props) {
    return h('div', { className: `p2i-row${props.between === true ? ' between' : ''}${props.wrap === true ? ' wrap' : ''}` },
        props.label === undefined ? null : h('span', { className: 'p2i-label' }, props.label),
        ...(props.children === undefined ? [] : (Array.isArray(props.children) ? props.children : [props.children])));
}

/**
 * 数字输入（毫米、dpi 之类的）。
 * @param props.value / props.onChange / props.min / props.max / props.step / props.suffix。
 */
function NumberInput(props) {
    return h('span', { className: 'p2i-row' },
        h('input', {
            className: 'p2i-input p2i-number',
            type: 'number',
            value: String(props.value),
            min: props.min,
            max: props.max,
            step: props.step ?? 1,
            disabled: props.disabled === true,
            onChange: (event) => props.onChange(Number(event.target.value))
        }),
        props.suffix === undefined ? null : h('span', { className: 'p2i-hint' }, props.suffix));
}

/**
 * 设置面板。
 * @param props.settings / props.onChange / props.doc / props.plan / props.onPickDir / props.onResetDir。
 * @returns React 元素。
 */
function SettingsPane(props) {
    const { settings, onChange, doc, plan } = props;
    const isCompose = settings.mode === 'long' || settings.mode === 'sheet2' || settings.mode === 'sheet4';
    const isSheet = settings.mode === 'sheet2' || settings.mode === 'sheet4';

    const modes = state.MODES.map((mode) => {
        const Icon = MODE_ICONS[mode.value] ?? icons.PagesIcon;
        return h('button', {
            key: mode.value,
            className: `p2i-mode${settings.mode === mode.value ? ' active' : ''}`,
            title: mode.hint,
            onClick: () => onChange({ mode: mode.value })
        }, h(Icon, { size: 14 }), h('span', {}, mode.label));
    });

    const dpiSegments = state.DPI_PRESETS.map((dpi) => h('button', {
        key: dpi,
        className: settings.dpi === dpi ? 'active' : '',
        onClick: () => onChange({ dpi })
    }, dpi));

    return h('div', { className: 'p2i-pane' },
        h('div', { className: 'p2i-section' },
            h('header', {}, h(icons.PagesIcon, { size: 13 }), '导出方式'),
            h('div', {},
                h('div', { className: 'p2i-modes' }, ...modes),
                h('div', { className: 'p2i-hint' }, (state.MODES.find((mode) => mode.value === settings.mode) ?? {}).hint ?? ''),
                isSheet && plan !== null && plan !== undefined && plan.paper !== null
                    ? h('div', { className: 'p2i-paper' },
                        h(icons.InfoIcon, { size: 13 }),
                        h('span', {}, `目标纸张：${plan.paper.name}（${plan.paper.orientation === 'landscape' ? '横向' : '纵向'}`
                            + `${plan.paper.mm === undefined ? '' : `，${plan.paper.mm[0]}×${plan.paper.mm[1]} mm`}）`
                            + `${plan.paper.scale !== undefined && Math.abs(plan.paper.scale - 1) > 1e-6 ? `，页面缩放 ${(plan.paper.scale * 100).toFixed(1)}%` : '，页面 1:1'}`))
                    : null)),

        h('div', { className: 'p2i-section' },
            h('header', {}, h(icons.DownloadIcon, { size: 13 }), '画质与格式'),
            h('div', {},
                h(Row, { label: '分辨率' }, h('div', { className: 'p2i-seg' }, ...dpiSegments),
                    h(NumberInput, { value: settings.dpi, min: 24, max: 1200, onChange: (dpi) => onChange({ dpi: state.clamp(dpi, 24, 1200) }) })),
                h('div', { className: 'p2i-hint' }, '300 dpi 是「高清打印」档：A4 出 2480 × 3508 px。600 dpi 更大也更慢。'),
                h(Row, { label: '格式' },
                    h('div', { className: 'p2i-seg' },
                        h('button', { className: settings.format === 'png' ? 'active' : '', onClick: () => onChange({ format: 'png' }) }, 'PNG'),
                        h('button', {
                            className: settings.format === 'jpg' ? 'active' : '',
                            disabled: isCompose,
                            title: isCompose ? '长图与拼接只出 PNG' : '体积更小的有损格式',
                            onClick: () => onChange({ format: 'jpg' })
                        }, 'JPG')),
                    settings.format === 'jpg'
                        ? h('span', { className: 'p2i-row' },
                            h('span', { className: 'p2i-hint' }, '质量'),
                            h(NumberInput, { value: settings.quality, min: 1, max: 100, onChange: (quality) => onChange({ quality: state.clamp(quality, 1, 100) }) }))
                        : null),
                h(Row, { label: '背景' },
                    h('div', { className: 'p2i-seg' },
                        h('button', { className: settings.background === 'white' ? 'active' : '', onClick: () => onChange({ background: 'white' }) }, '白'),
                        h('button', { className: settings.background === 'black' ? 'active' : '', onClick: () => onChange({ background: 'black' }) }, '黑'),
                        h('button', {
                            className: settings.background === 'transparent' ? 'active' : '',
                            disabled: settings.format === 'jpg',
                            title: settings.format === 'jpg' ? 'JPG 没有透明通道' : 'PNG 透明底',
                            onClick: () => onChange({ background: 'transparent' })
                        }, '透明'))),
                isCompose ? null : h('div', { className: 'p2i-hint' }, '透明底适合放到 PPT / 海报上叠加。'))),

        isSheet
            ? h('div', { className: 'p2i-section' },
                h('header', {}, h(MODE_ICONS[settings.mode], { size: 13 }), '纸张拼接'),
                h('div', {},
                    h(Row, { label: '目标纸' },
                        h('select', {
                            className: 'p2i-select',
                            value: settings.target,
                            onChange: (event) => onChange({ target: event.target.value })
                        }, ...state.PAPER_CHOICES.map((choice) => h('option', { key: choice.value, value: choice.value }, choice.label)))),
                    h(Row, { label: '方向' },
                        h('div', { className: 'p2i-seg' },
                            h('button', { className: settings.orientation === 'auto' ? 'active' : '', onClick: () => onChange({ orientation: 'auto' }) }, '自动'),
                            h('button', { className: settings.orientation === 'portrait' ? 'active' : '', onClick: () => onChange({ orientation: 'portrait' }) }, '纵向'),
                            h('button', { className: settings.orientation === 'landscape' ? 'active' : '', onClick: () => onChange({ orientation: 'landscape' }) }, '横向'))),
                    h(Row, { label: '边距' }, h(NumberInput, { value: settings.marginMm, min: 0, max: 100, step: 1, suffix: 'mm（四周留白）', onChange: (marginMm) => onChange({ marginMm }) })),
                    h(Row, { label: '格间缝' }, h(NumberInput, { value: settings.gutterMm, min: 0, max: 100, step: 1, suffix: 'mm（拼版中缝）', onChange: (gutterMm) => onChange({ gutterMm }) })),
                    h('label', { className: 'p2i-switch' },
                        h('input', {
                            type: 'checkbox',
                            checked: settings.cropMarks === true,
                            onChange: (event) => onChange({ cropMarks: event.target.checked })
                        }), '画裁切标记（格子四角的黑 L 线，裁纸用）')))
            : null,

        settings.mode === 'long'
            ? h('div', { className: 'p2i-section' },
                h('header', {}, h(icons.LongIcon, { size: 13 }), '长图排版'),
                h('div', {},
                    h(Row, { label: '页间缝' }, h(NumberInput, { value: settings.gapMm, min: 0, max: 100, step: 1, suffix: 'mm', onChange: (gapMm) => onChange({ gapMm }) })),
                    h(Row, { label: '四周留白' }, h(NumberInput, { value: settings.marginMm, min: 0, max: 100, step: 1, suffix: 'mm', onChange: (marginMm) => onChange({ marginMm }) })),
                    h('div', { className: 'p2i-hint' }, '页面按选中顺序从上往下排；窄页会左右居中，字号不会被缩放。')))
            : null,

        h('div', { className: 'p2i-section' },
            h('header', {}, h(icons.FolderIcon, { size: 13 }), '保存位置'),
            h('div', {},
                h('div', { className: 'p2i-path p2i-mono' }, props.outDir),
                h('div', { className: 'p2i-row wrap' },
                    h('button', { className: 'p2i-btn tiny', onClick: props.onPickDir }, h(icons.FolderIcon, { size: 12 }), '选文件夹'),
                    h('button', {
                        className: 'p2i-btn tiny',
                        disabled: settings.outDir === '',
                        title: '回到「PDF 所在文件夹」',
                        onClick: props.onResetDir
                    }, '用源文件夹')),
                h('div', { className: 'p2i-hint' }, settings.outDir === ''
                    ? '默认导出到 PDF 所在文件夹。'
                    : '已指定自定义目录（不会写回 PDF 源文件夹）。'),
                doc === null ? null : h('div', { className: 'p2i-hint' }, `源文件：${doc.path}`))),

        h('div', { className: 'p2i-section' },
            h('header', {}, h(icons.DownloadIcon, { size: 13 }), '文件命名'),
            h('div', {},
                h('input', {
                    className: 'p2i-input',
                    placeholder: state.defaultTemplate(settings.mode),
                    value: settings.nameTemplate,
                    onChange: (event) => onChange({ nameTemplate: event.target.value }),
                    title: '留空就用默认命名'
                }),
                h('div', { className: 'p2i-hint' }, state.templateHint(settings.mode)),
                h('label', { className: 'p2i-switch' },
                    h('input', {
                        type: 'checkbox',
                        checked: settings.overwrite === true,
                        onChange: (event) => onChange({ overwrite: event.target.checked })
                    }), '覆盖同名文件（不勾选则自动加 -1、-2）'))));
}

module.exports = { SettingsPane, Row, NumberInput };
