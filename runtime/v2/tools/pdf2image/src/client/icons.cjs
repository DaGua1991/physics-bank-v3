'use strict';

/**
 * 面板用的图标：全是内联 SVG（没有网络请求，也不依赖图标库）。
 *
 * 每个图标都是一个 React 函数组件，接 `{ size, className }`；描边用
 * `currentColor`，于是自动跟着 DSH 的主题色走。
 */

const React = require('react');

/**
 * 造一个「线条图标」组件。
 * @param options.paths 子元素数组（path/circle/rect…）。
 * @param options.strokeWidth 线宽。
 * @param options.viewBox viewBox。
 * @returns {Function} React 组件。
 */
function icon(options) {
    const viewBox = options.viewBox ?? '0 0 24 24';
    const strokeWidth = options.strokeWidth ?? 1.7;
    const filled = options.filled === true;
    const Component = (props) => React.createElement('svg', {
        width: props.size ?? 16,
        height: props.size ?? 16,
        viewBox,
        className: props.className,
        fill: filled ? 'currentColor' : 'none',
        stroke: filled ? 'none' : 'currentColor',
        strokeWidth: filled ? undefined : strokeWidth,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false'
    }, ...options.paths.map((path, index) => React.createElement(path[0], { key: index, ...path[1] })));
    Component.displayName = options.name ?? 'Icon';
    return Component;
}

/** 圆点 + 横线。 */
const P = (d, extra = {}) => ['path', { d, ...extra }];

const PagesIcon = icon({
    name: 'PagesIcon',
    paths: [
        P('M7 3h7l4 4v14H7z'),
        P('M14 3v4h4'),
        P('M10 13h5M10 17h5')
    ]
});

const LongIcon = icon({
    name: 'LongIcon',
    paths: [
        ['rect', { x: 6, y: 3, width: 12, height: 7, rx: 1 }],
        ['rect', { x: 6, y: 13, width: 12, height: 8, rx: 1 }]
    ]
});

const Sheet2Icon = icon({
    name: 'Sheet2Icon',
    paths: [
        ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 1.5 }],
        P('M12 5v14')
    ]
});

const Sheet4Icon = icon({
    name: 'Sheet4Icon',
    paths: [
        ['rect', { x: 3, y: 3, width: 18, height: 18, rx: 1.5 }],
        P('M12 3v18M3 12h18')
    ]
});

const UploadIcon = icon({
    name: 'UploadIcon',
    paths: [
        P('M12 16V4'),
        P('M7 9l5-5 5 5'),
        P('M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3')
    ]
});

const FolderIcon = icon({
    name: 'FolderIcon',
    paths: [
        P('M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z')
    ]
});

const RefreshIcon = icon({
    name: 'RefreshIcon',
    paths: [
        P('M20 12a8 8 0 10-3 6.2'),
        P('M20 5v5h-5')
    ]
});

const ExternalIcon = icon({
    name: 'ExternalIcon',
    paths: [
        P('M14 4h6v6'),
        P('M20 4l-8 8'),
        P('M19 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1h5')
    ]
});

const CheckIcon = icon({
    name: 'CheckIcon',
    paths: [P('M4.5 12.5l5 5 10-11')]
});

const CloseIcon = icon({
    name: 'CloseIcon',
    paths: [P('M6 6l12 12M18 6L6 18')]
});

const RevealIcon = icon({
    name: 'RevealIcon',
    paths: [
        P('M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z'),
        ['circle', { cx: 12, cy: 14, r: 2.6 }]
    ]
});

const DownloadIcon = icon({
    name: 'DownloadIcon',
    paths: [
        P('M12 4v11'),
        P('M7 10l5 5 5-5'),
        P('M4 19h16')
    ]
});

const StopIcon = icon({
    name: 'StopIcon',
    paths: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }]]
});

const WarnIcon = icon({
    name: 'WarnIcon',
    paths: [
        P('M12 4l9 16H3z'),
        P('M12 10v4.5M12 17.4v.2')
    ]
});

const InfoIcon = icon({
    name: 'InfoIcon',
    paths: [
        ['circle', { cx: 12, cy: 12, r: 8.5 }],
        P('M12 11v5.5M12 7.8v.2')
    ]
});

const RangeIcon = icon({
    name: 'RangeIcon',
    paths: [
        P('M4 8h16M4 16h16'),
        ['circle', { cx: 9, cy: 8, r: 2 }],
        ['circle', { cx: 15, cy: 16, r: 2 }]
    ]
});

const OddIcon = icon({
    name: 'OddIcon',
    paths: [
        ['rect', { x: 4, y: 3, width: 11, height: 8, rx: 1 }],
        ['rect', { x: 9, y: 13, width: 11, height: 8, rx: 1 }]
    ]
});

const TrashIcon = icon({
    name: 'TrashIcon',
    paths: [
        P('M5 7h14'),
        P('M9 7V4h6v3'),
        P('M6.5 7l1 13h9l1-13')
    ]
});

/**
 * 侧边栏 / 主区入口图标：一页纸转成图片。
 * 这个图标在 16–20 px 下也要认得出，所以只画「纸 + 小图」两件事。
 */
const PanelIcon = (props) => React.createElement('svg', {
    width: props.size ?? 18,
    height: props.size ?? 18,
    viewBox: '0 0 24 24',
    className: props.className,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false'
},
React.createElement('path', { d: 'M5 3h7l4 4v14H5z' }),
React.createElement('path', { d: 'M12 3v4h4' }),
React.createElement('rect', { x: 9, y: 12, width: 11, height: 8, rx: 1.5, fill: 'var(--dsw-alias-bg-base, #fff)' }),
React.createElement('circle', { cx: 12.4, cy: 15, r: 1.1 }),
React.createElement('path', { d: 'M9.6 19.4l4-3.4 2.6 2.2 1.6-1.3 1.6 2.5' })
);

/** 转圈（进度用）。 */
const Spinner = (props) => React.createElement('span', {
    className: `p2i-spinner${props.className === undefined ? '' : ` ${props.className}`}`,
    style: props.size === undefined ? undefined : { width: props.size, height: props.size },
    'aria-hidden': 'true'
});

module.exports = {
    PanelIcon,
    PagesIcon,
    LongIcon,
    Sheet2Icon,
    Sheet4Icon,
    UploadIcon,
    FolderIcon,
    RefreshIcon,
    ExternalIcon,
    CheckIcon,
    CloseIcon,
    RevealIcon,
    DownloadIcon,
    StopIcon,
    WarnIcon,
    InfoIcon,
    RangeIcon,
    OddIcon,
    TrashIcon,
    Spinner
};
