'use strict';

/**
 * 浏览器侧插件入口：把「PDF 转图片」挂到 DSH 的三个位置上。
 *
 *   1. 右侧栏标签页类型（sidebarRightTabs + sidebar.right.pane.tab）——
 *      可以在会话右侧的停靠面板里打开、分屏、拖成浮窗；
 *   2. 左侧栏图标（sidebar.panellist）——点一下在主区以整页形式打开；
 *   3. 主区整页（main）——与右侧栏渲染同一个组件。
 *
 * 三处渲染的是同一个 Pdf2ImageWorkbench，因此功能、文案完全一致。
 */

const { Pdf2ImageWorkbench, TITLE } = require('./ui.cjs');
const { PanelIcon } = require('./icons.cjs');
const { installStyles } = require('./styles.cjs');

/** 包名，同时也是标签页类型 id。 */
const PACKAGE_NAME = 'dsh-pdf2image';

/** 标签页类型 id。 */
const TAB_ID = PACKAGE_NAME;

/** 标签页种类。 */
const TAB_KIND = 'pdf2image';

/** 左侧栏入口与主区面板共用的 id。 */
const PANEL_ID = 'pdf2image';

/** 入口排序（右侧栏指南与左侧栏图标列）。 */
const ORDER = 48;

/** 需要等待的客户端服务。 */
const inject = ['slots', 'sidebarRightTabs'];

/**
 * 客户端插件主体。
 * @param ctx 客户端根上下文。
 */
function apply(ctx) {
    // 样式表随插件生命周期挂载/卸载。
    ctx.effect(() => installStyles(), 'pdf2image: styles');

    // 右侧栏：标签页类型 + 指南入口。
    ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        priority: 'extension',
        title: () => TITLE,
        guide: [
            {
                id: 'pdf2image',
                order: ORDER,
                title: () => TITLE,
                description: () => 'PDF → 高清 PNG：全页预览、任意选页、逐页 / 长图 / 纸张拼接，本机渲染',
                icon: PanelIcon
            }
        ]
    }), 'pdf2image: tab type');

    // 右侧栏：标签页内容。
    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TAB_ID
    }, Pdf2ImageWorkbench)), 'pdf2image: tab body');

    // 左侧栏：图标入口。
    ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: ORDER,
        label: () => TITLE
    }, PanelIcon)), 'pdf2image: sidebar entry');

    // 主区：整页工作台。
    ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID
    }, Pdf2ImageWorkbench)), 'pdf2image: main panel');
}

exports.PACKAGE_NAME = PACKAGE_NAME;
exports.TAB_ID = TAB_ID;
exports.TAB_KIND = TAB_KIND;
exports.PANEL_ID = PANEL_ID;
exports.TITLE = TITLE;
exports.apply = apply;
exports.inject = inject;
