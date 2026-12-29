'use strict';

/**
 * 页面网格：所有页的缩略图 + 勾选。
 *
 * 交互（和常见的图片选择器一致）：
 *   - 点一下：选中/取消这一页；
 *   - Shift + 点：从上次点的那页连选到这一页；
 *   - 工具栏：全选 / 反选 / 奇数页 / 偶数页 / 清空 / 范围输入（1-3,5,8-）。
 *
 * 缩略图是懒加载的：只有滚到（或快滚到）视口里的页才去宿主那边要图，
 * 于是 800 页的 PDF 也是秒开。
 */

const React = require('react');
const icons = require('./icons.cjs');

const h = React.createElement;

/**
 * 页面网格组件。
 * @param props 见下方解构。
 * @returns React 元素。
 */
function PageGrid(props) {
    const { doc, thumbs, selection, anchor, rangeText, onRangeText, onToggle, onAction, onNeedPages, onJump } = props;
    const scrollRef = React.useRef(null);
    const requestedRef = React.useRef(new Set());

    /**
     * 懒加载：观察所有页卡片，进入视口的页交给上层批量取缩略图。
     * 环境里没有 IntersectionObserver（旧浏览器 / 测试桩）时退化成「全要」。
     */
    React.useEffect(() => {
        requestedRef.current = new Set();
        if (doc === null || doc === undefined) return () => {};
        const root = scrollRef.current;
        const pages = [];
        for (let page = 1; page <= doc.pages; page += 1) pages.push(page);
        if (typeof IntersectionObserver === 'undefined' || root === null) {
            onNeedPages(pages);
            return () => {};
        }
        const observer = new IntersectionObserver((entries) => {
            const visible = [];
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const page = Number(entry.target.getAttribute('data-page'));
                if (requestedRef.current.has(page)) continue;
                requestedRef.current.add(page);
                visible.push(page);
            }
            if (visible.length > 0) onNeedPages(visible);
        }, { root, rootMargin: '400px 0px' });
        const nodes = root.querySelectorAll('[data-page]');
        for (const node of nodes) observer.observe(node);
        return () => observer.disconnect();
    }, [doc?.id, doc?.pages]);

    if (doc === null || doc === undefined) return null;

    const cards = [];
    for (let page = 1; page <= doc.pages; page += 1) {
        const thumb = thumbs.get(page);
        const selected = selection.has(page);
        cards.push(h('div', {
            key: page,
            className: `p2i-page${selected ? ' selected' : ''}${anchor === page ? ' anchor' : ''}`,
            'data-page': page,
            role: 'checkbox',
            'aria-checked': selected,
            tabIndex: 0,
            title: `第 ${page} 页${selected ? '（已选）' : ''}`,
            onClick: (event) => onToggle(page, event.shiftKey === true),
            onDoubleClick: () => onJump?.(page),
            onKeyDown: (event) => {
                if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    onToggle(page, event.shiftKey === true);
                }
            }
        },
        h('span', { className: 'p2i-badge' }, selected ? h(icons.CheckIcon, { size: 11 }) : ''),
        h('span', { className: `p2i-thumb${thumb === undefined ? ' skeleton' : ''}` },
            thumb === undefined ? null : h('img', { src: thumb.url, alt: `第 ${page} 页缩略图`, loading: 'lazy', draggable: false })),
        h('span', { className: 'p2i-page-label' },
            h('span', { className: 'p2i-index' }, `第 ${page} 页`),
            thumb === undefined ? null : h('span', { className: 'p2i-count' }, `${thumb.width}×${thumb.height}`))));
    }

    return h('div', { className: 'p2i-col' },
        h('div', { className: 'p2i-gridbar' },
            h('button', { className: 'p2i-btn tiny', onClick: () => onAction('all'), title: '全选所有页' }, '全选'),
            h('button', { className: 'p2i-btn tiny', onClick: () => onAction('none'), title: '清空选择' }, '清空'),
            h('button', { className: 'p2i-btn tiny', onClick: () => onAction('invert'), title: '已选变没选、没选变已选' }, '反选'),
            h('button', { className: 'p2i-btn tiny', onClick: () => onAction('odd'), title: '只选奇数页' }, '奇数页'),
            h('button', { className: 'p2i-btn tiny', onClick: () => onAction('even'), title: '只选偶数页' }, '偶数页'),
            h('span', { className: 'p2i-spacer' }),
            h('span', { className: 'p2i-row' },
                h(icons.RangeIcon, { size: 13 }),
                h('input', {
                    className: 'p2i-input',
                    style: { width: '104px' },
                    placeholder: '如 1-3,5,8-',
                    value: rangeText,
                    title: '输入页码范围后按回车：勾选这些页（不会清掉已选的）',
                    onChange: (event) => onRangeText(event.target.value),
                    onKeyDown: (event) => {
                        if (event.key === 'Enter') onAction('range');
                    }
                }))),
        h('div', { className: 'p2i-scroll', ref: scrollRef },
            h('div', { className: 'p2i-grid' }, ...cards)));
}

module.exports = { PageGrid };
