'use strict';

/**
 * 右侧下半部分：导出预览 + 导出按钮 / 进度 / 结果。
 *
 * 「导出预览」是真的低 dpi 渲染（宿主那边跑一遍和正式导出**完全一样**的排版），
 * 所以看到的就是拿到的东西，只是分辨率低一些。
 */

const React = require('react');
const icons = require('./icons.cjs');
const state = require('./state.cjs');

const h = React.createElement;

/**
 * 统计一行。
 * @param props.label / props.value / props.mono。
 */
function Stat(props) {
    return h('div', { className: 'p2i-stat' },
        h('span', {}, `${props.label}：`),
        h('b', { className: props.mono === true ? 'p2i-mono' : undefined }, props.value));
}

/**
 * 导出预览。
 *
 * 两种「看细节」的办法，都不依赖新开标签页（DSH 桌面端会拦掉 window.open）：
 *   1. 面板内缩放：适应 / 1:1 / 2×，1:1 起可以在框里滚动看像素；
 *   2. 「用系统看图打开」：交给宿主 spawn `open`，在预览.app 里看原图。
 *
 * 拼接模式会把**每一张纸**都列在下面的缩略条里（宿主一次画完），点哪张看哪张。
 *
 * @param props.preview / props.loading / props.plan / props.estimate / props.error /
 *        props.autoPreview / props.onRefresh / props.onOpenFull / props.onOpenFile。
 * @returns React 元素。
 */
function PreviewPane(props) {
    const { preview, loading, plan } = props;
    const [zoom, setZoom] = React.useState('fit');
    const [active, setActive] = React.useState(0);

    /** 预览换了（重新渲染 / 换了参数）就回到第一张、回到适应档。 */
    const previewKeyValue = preview === null || preview === undefined
        ? ''
        : `${preview.files?.[0]?.file ?? preview.url ?? ''}|${preview.width}x${preview.height}|${preview.partial === true}`;
    React.useEffect(() => {
        setActive(0);
        setZoom('fit');
    }, [previewKeyValue]);

    const files = preview === null || preview === undefined
        ? []
        : (Array.isArray(preview.files) && preview.files.length > 0
            ? preview.files
            : [{ url: preview.url, filePath: preview.filePath, width: preview.width, height: preview.height, pages: [], index: 1 }]);
    const current = files[Math.min(active, Math.max(0, files.length - 1))];
    const manyFiles = files.length > 1;

    /** 缩放档：'fit' 用 CSS 夹住；数字档直接给像素宽（高度 auto 保持比例）。 */
    const imageStyle = zoom === 'fit' || current === undefined
        ? undefined
        : { width: `${Math.round((current.width ?? 0) * zoom)}px`, maxWidth: 'none', maxHeight: 'none' };
    const bodyClass = `p2i-preview-body${zoom === 'fit' ? ' fit' : ' actual'}`;

    const head = h('div', { className: 'p2i-preview-head' },
        h(icons.ExternalIcon, { size: 13 }),
        h('span', {}, '导出预览'),
        h('span', { className: 'p2i-spacer' }),
        preview === null || preview === undefined
            ? null
            : h('div', { className: 'p2i-seg' },
                h('button', {
                    className: zoom === 'fit' ? 'active' : '',
                    title: '整张缩略：一眼看全，比例和成品一致',
                    onClick: () => setZoom('fit')
                }, '适应'),
                h('button', {
                    className: zoom === 1 ? 'active' : '',
                    title: '按预览图的真实像素 1:1 显示，可在框里滚动看细节',
                    onClick: () => setZoom(1)
                }, '1:1'),
                h('button', {
                    className: zoom === 2 ? 'active' : '',
                    title: '放大到 200% 看细节',
                    onClick: () => setZoom(2)
                }, '2×')),
        preview === null || preview === undefined
            ? null
            : h('button', {
                className: 'p2i-btn tiny ghost',
                title: '用系统默认看图应用打开这张预览（DSH 里 window.open 可能被拦，这条路一定通）',
                onClick: () => props.onOpenFile?.(current?.filePath)
            }, h(icons.ExternalIcon, { size: 12 }), '看原图'),
        h('button', {
            className: 'p2i-btn tiny ghost',
            title: '立刻按当前设置重出预览',
            disabled: loading,
            onClick: props.onRefresh
        }, loading ? h(icons.Spinner, { size: 12 }) : h(icons.RefreshIcon, { size: 12 }), '刷新'));

    if (props.error !== null && props.error !== undefined) {
        return h('div', { className: 'p2i-preview' }, head,
            h('div', { className: 'p2i-error', style: { margin: '9px' } },
                h(icons.WarnIcon, { size: 14 }), h('span', {}, props.error)));
    }

    const body = preview === null || preview === undefined || current === undefined
        ? h('div', { className: 'p2i-preview-empty' },
            loading
                ? h('span', { className: 'p2i-row', style: { justifyContent: 'center' } }, h(icons.Spinner, { size: 14 }), '正在渲染预览…')
                : '勾选页面后这里会显示导出效果')
        : h('div', { className: bodyClass },
            h('img', {
                src: current.url,
                style: imageStyle,
                alt: manyFiles ? `第 ${current.index} 张纸的预览` : '导出预览',
                title: '点一下在新标签页看原图（若被拦，用右上角「看原图」）',
                onClick: props.onOpenFull
            }));

    /** 缩略条：拼接模式下把每一张纸都摆出来。 */
    const strip = manyFiles
        ? h('div', { className: 'p2i-preview-strip' }, ...files.map((file, index) => h('button', {
            key: file.file ?? index,
            className: index === active ? 'active' : '',
            title: `第 ${file.index} 张纸${file.pages?.length ? `（第 ${file.pages.join('、')} 页）` : ''}`,
            onClick: () => {
                setActive(index);
                setZoom('fit');
            }
        },
        h('img', { src: file.url, alt: `第 ${file.index} 张`, loading: 'lazy', decoding: 'async' }),
        h('span', {}, `第 ${file.index} 张`),
        file.pages?.length ? h('span', {}, `P${file.pages.join(',')}`) : null)))
        : null;

    /** 说清楚这张预览覆盖了成品的多少。 */
    const previewNote = [];
    if (preview !== null && preview !== undefined) {
        const sizeText = manyFiles
            ? `共 ${files.length} 张预览图，当前第 ${current?.index ?? 1} 张 ${current?.width ?? 0} × ${current?.height ?? 0} px`
            : `预览图 ${current?.width ?? 0} × ${current?.height ?? 0} px`;
        previewNote.push(sizeText);
        if (typeof preview.partialNote === 'string' && preview.partialNote !== '') {
            previewNote.push(preview.partialNote);
        } else if (preview.partial === true && preview.previewPages !== null && preview.pages !== null) {
            previewNote.push(`整张太长，这里只画了前 ${preview.previewPages} / ${preview.pages} 页（成品是全部页）`);
        } else if (preview.kind === 'sheet' && preview.sheets !== null && preview.sheets > 1) {
            previewNote.push(`一共 ${preview.sheets} 张纸，下面都能点开看`);
        } else if (preview.kind === 'long' && preview.pages !== null) {
            previewNote.push(`已含全部 ${preview.pages} 页`);
        } else if (preview.kind === 'page' && current?.pages?.length === 1) {
            previewNote.push(`预览的是第 ${current.pages[0]} 页`);
        }
        previewNote.push(zoom === 'fit' ? '按原比例显示' : '按 ' + (zoom === 1 ? '1:1' : '200%') + ' 显示，可在框内滚动');
    }

    const planStats = [];
    if (plan !== null && plan !== undefined) {
        planStats.push(h(Stat, { key: 'count', label: '输出文件', value: `${plan.count} 个` }));
        planStats.push(h(Stat, { key: 'dims', label: plan.count > 1 ? '最大尺寸' : '尺寸', value: state.formatDims(plan.maxWidth, plan.maxHeight) }));
        if (plan.paper !== null && plan.paper !== undefined) {
            planStats.push(h(Stat, {
                key: 'paper',
                label: '纸张',
                value: `${plan.paper.name} · ${plan.paper.orientation === 'landscape' ? '横向' : '纵向'}`
                    + `${plan.paper.mm === undefined ? '' : ` · ${plan.paper.mm[0]}×${plan.paper.mm[1]} mm`}`
            }));
        }
        if (props.estimate !== null && props.estimate !== undefined && props.estimate.bytes > 0) {
            planStats.push(h(Stat, {
                key: 'size',
                label: '预计体积',
                value: `${state.formatBytes(props.estimate.bytes)}${props.estimate.approximate ? '（估算）' : ''}`
            }));
        }
        planStats.push(h(Stat, { key: 'total', label: '总像素', value: `${(plan.totalPixels / 1e6).toFixed(1)} M` }));
        if (plan.files.length > 0) {
            planStats.push(h(Stat, { key: 'name', label: '文件名', value: plan.files[0].name, mono: true }));
            if (plan.truncated) planStats.push(h(Stat, { key: 'more', label: '其余', value: `还有 ${plan.count - plan.files.length} 个同名规则的文件` }));
        }
        if (typeof plan.note === 'string' && plan.note !== '') planStats.push(h(Stat, { key: 'note', label: '说明', value: plan.note }));
        planStats.push(h(Stat, { key: 'dir', label: '保存到', value: plan.outDir, mono: true }));
    }

    return h('div', { className: 'p2i-preview' }, head, body,
        plan !== null && plan !== undefined && typeof plan.warning === 'string' && plan.warning !== ''
            ? h('div', { className: 'p2i-error', style: { margin: '0 9px 9px' } },
                h(icons.WarnIcon, { size: 14 }), h('span', {}, plan.warning))
            : null,
        previewNote.length === 0 ? null : h('div', { className: 'p2i-hint p2i-preview-note' }, previewNote.join(' · ')),
        strip,
        planStats.length === 0 ? null : h('div', { className: 'p2i-stats' }, ...planStats));
}

/**
 * 导出按钮 + 进度 + 结果。
 * @param props.task / props.result / props.onExport / props.onCancel / props.onReveal / props.onOpenFile /
 *        props.disabled / props.reason / props.dpi / props.mode。
 * @returns React 元素。
 */
function ExportPane(props) {
    const { task, result } = props;
    const running = task !== null && task !== undefined && task.status === 'running';

    const items = [];
    items.push(h('div', { className: 'p2i-row between' },
        h('button', {
            className: 'p2i-btn primary',
            disabled: props.disabled === true || running,
            title: props.reason ?? '按当前设置导出',
            onClick: props.onExport
        }, running ? h(icons.Spinner, { size: 13 }) : h(icons.DownloadIcon, { size: 13 }), running ? '导出中…' : '导出'),
        running
            ? h('button', { className: 'p2i-btn danger tiny', onClick: props.onCancel }, h(icons.StopIcon, { size: 12 }), '取消')
            : null,
        h('span', { className: 'p2i-spacer' }),
        h('span', { className: 'p2i-count' }, props.disabled === true ? (props.reason ?? '') : `将导出 ${props.count} 个文件（${props.dpi} dpi）`)));

    if (running) {
        items.push(h('div', { className: 'p2i-progress' },
            h('div', { className: 'p2i-bar' }, h('i', { style: { width: `${Math.round((task.ratio ?? 0) * 100)}%` } })),
            h('div', { className: 'p2i-hint' }, `${task.label}：${task.detail === '' ? '准备中…' : task.detail}`
                + `（${task.done}/${task.total}，已用 ${state.formatDuration(task.ms)}）`)));
    }

    if (task !== null && task !== undefined && task.status === 'error') {
        items.push(h('div', { className: 'p2i-error' },
            h(icons.WarnIcon, { size: 14 }),
            h('span', {}, `导出失败：${task.error?.message ?? '未知错误'}`)));
    }

    if (result !== null && result !== undefined && result.files.length > 0) {
        items.push(h('div', { className: 'p2i-row between' },
            h('span', { className: 'p2i-hint' }, `已导出 ${result.files.length} 个文件 · 共 ${state.formatBytes(result.summary.totalBytes)} · 用时 ${state.formatDuration(result.summary.ms)}`),
            h('button', {
                className: 'p2i-btn tiny',
                onClick: () => props.onReveal(result.summary.firstPath)
            }, h(icons.RevealIcon, { size: 12 }), '在访达中显示')));
        items.push(h('div', { className: 'p2i-result' }, ...result.files.map((file, index) => h('div', {
            key: `${file.path}-${index}`,
            className: 'p2i-result-item'
        },
        h(icons.CheckIcon, { size: 12 }),
        h('span', { className: 'p2i-result-name', title: file.path }, file.name),
        h('span', { className: 'p2i-result-size' }, `${file.width}×${file.height} · ${state.formatBytes(file.bytes)}`),
        h('button', { className: 'p2i-btn tiny ghost', title: '用系统默认应用打开', onClick: () => props.onOpenFile(file.path) }, h(icons.ExternalIcon, { size: 11 })),
        h('button', { className: 'p2i-btn tiny ghost', title: '在访达中显示', onClick: () => props.onReveal(file.path) }, h(icons.RevealIcon, { size: 11 }))))));
        items.push(h('div', { className: 'p2i-path p2i-mono' }, result.outDir));
    }

    return h('div', { className: 'p2i-section' },
        h('header', {}, h(icons.DownloadIcon, { size: 13 }), '导出'),
        h('div', {}, ...items));
}

module.exports = { PreviewPane, ExportPane, Stat };
