window.__ModuleLoader__.load({
	id: "dsh-pdf2image",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		// —— 本地模块表：只有插件自己的 ./xxx.cjs 走这里，其余交给平台 require ——
		const __factories = new Map();
		const __instances = new Map();
		const __define = (id, factory) => { __factories.set(id, factory); };
		const __localRequire = (id) => {
			if (!__factories.has(id)) return require(id);
			if (!__instances.has(id)) {
				const instance = { exports: {} };
				__instances.set(id, instance);
				__factories.get(id)(instance, instance.exports, __localRequire);
			}
			return __instances.get(id).exports;
		};

		__define("./api.cjs", (module, exports, require) => {
			'use strict';

			/**
			 * 浏览器侧的宿主接口封装。
			 *
			 * 全部走同源相对路径：DSH 的 web GUI 把 `/pdf2img/*` 交给插件注册的路由，
			 * 浏览器的签名 cookie 自动带上，因此这里不需要 token、也不需要 CORS。
			 */

			/** 路径前缀，与宿主半边 `src/host/routes.cjs` 的 PREFIX 一致。 */
			const PREFIX = '/pdf2img';

			/** 接口错误。 */
			class ApiError extends Error {
			    /**
			     * @param message 人类可读说明。
			     * @param code 机器可读错误码。
			     * @param status HTTP 状态码。
			     */
			    constructor(message, code, status) {
			        super(message);
			        this.name = 'ApiError';
			        this.code = code;
			        this.status = status;
			    }
			}

			/**
			 * 发一个 JSON 请求。
			 * @param pathname 路径。
			 * @param options.method / options.body / options.signal。
			 * @returns {Promise<object>} 应答。
			 */
			async function request(pathname, options = {}) {
			    let response;
			    try {
			        response = await fetch(pathname, {
			            method: options.method ?? 'GET',
			            headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
			            body: options.body === undefined ? undefined : JSON.stringify(options.body),
			            signal: options.signal,
			            credentials: 'same-origin'
			        });
			    } catch (error) {
			        if (error?.name === 'AbortError') throw error;
			        throw new ApiError(`连不上宿主接口（${pathname}）：${error?.message ?? error}`, 'network', 0);
			    }

			    let payload = null;
			    try {
			        payload = await response.json();
			    } catch {
			        payload = null;
			    }
			    if (!response.ok || payload?.ok === false) {
			        const message = typeof payload?.message === 'string' && payload.message !== ''
			            ? payload.message
			            : `宿主接口返回 HTTP ${response.status}`;
			        throw new ApiError(message, payload?.code ?? 'http-error', response.status);
			    }
			    return payload ?? {};
			}

			/** 工具链与默认值。 */
			const status = (signal) => request(`${PREFIX}/status`, { signal });

			/** 弹系统对话框选 PDF。 */
			const pickPdf = () => request(`${PREFIX}/pick`, { method: 'POST', body: {} });

			/** 弹系统对话框选导出目录。 */
			const pickDir = (defaultLocation) => request(`${PREFIX}/pickdir`, { method: 'POST', body: { defaultLocation } });

			/** 打开本机路径的 PDF。 */
			const open = (path, signal) => request(`${PREFIX}/open`, { method: 'POST', body: { path }, signal });

			/**
			 * 上传一份 PDF（拖拽进来的）。
			 *
			 * 用 XHR 而不是 fetch：只有 XHR 能报「上传了多少字节」，几百 MB 的 PDF 拖进来
			 * 时界面上得有个进度，不然像卡死了。
			 *
			 * @param file File/Blob。
			 * @param options.onProgress (ratio) => void。
			 * @returns {Promise<object>} 文档信息。
			 */
			function upload(file, options = {}) {
			    return new Promise((resolve, reject) => {
			        const xhr = new XMLHttpRequest();
			        xhr.open('POST', `${PREFIX}/upload`, true);
			        xhr.withCredentials = true;
			        xhr.setRequestHeader('content-type', 'application/octet-stream');
			        xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name ?? 'upload.pdf'));
			        xhr.upload.onprogress = (event) => {
			            if (typeof options.onProgress === 'function' && event.lengthComputable) {
			                options.onProgress(event.loaded / event.total);
			            }
			        };
			        xhr.onerror = () => reject(new ApiError('上传失败：网络错误', 'network', 0));
			        xhr.onabort = () => reject(new ApiError('上传已取消', 'cancelled', 0));
			        xhr.onload = () => {
			            let payload = null;
			            try {
			                payload = JSON.parse(xhr.responseText);
			            } catch {
			                payload = null;
			            }
			            if (xhr.status >= 200 && xhr.status < 300 && payload?.ok === true) {
			                resolve(payload);
			                return;
			            }
			            reject(new ApiError(payload?.message ?? `上传失败（HTTP ${xhr.status}）`, payload?.code ?? 'upload-failed', xhr.status));
			        };
			        xhr.send(file);
			    });
			}

			/** 批量要缩略图。 */
			const thumbs = (body, signal) => request(`${PREFIX}/thumbs`, { method: 'POST', body, signal });

			/** 只要计划不要像素。 */
			const plan = (body, signal) => request(`${PREFIX}/plan`, { method: 'POST', body, signal });

			/** 起一个预览任务（低 dpi 真渲染）。 */
			const preview = (body, signal) => request(`${PREFIX}/preview`, { method: 'POST', body, signal });

			/** 起一个导出任务。 */
			const exportPdf = (body, signal) => request(`${PREFIX}/export`, { method: 'POST', body, signal });

			/** 查任务。 */
			const task = (id, signal) => request(`${PREFIX}/task?id=${encodeURIComponent(id)}`, { signal });

			/** 取消任务。 */
			const cancel = (id) => request(`${PREFIX}/cancel`, { method: 'POST', body: { id } });

			/** 在访达里显示。 */
			const reveal = (path) => request(`${PREFIX}/reveal`, { method: 'POST', body: { path } });

			/** 用系统默认应用打开。 */
			const openFile = (path) => request(`${PREFIX}/open-file`, { method: 'POST', body: { path } });

			/** 预览/缩略图缓存图的完整地址（给 <img> 用）。 */
			const cacheUrl = (relative) => (typeof relative === 'string' && relative.startsWith('/') ? relative : `${PREFIX}${relative ?? ''}`);

			module.exports = {
			    PREFIX,
			    ApiError,
			    request,
			    status,
			    pickPdf,
			    pickDir,
			    open,
			    upload,
			    thumbs,
			    plan,
			    preview,
			    exportPdf,
			    task,
			    cancel,
			    reveal,
			    openFile,
			    cacheUrl
			};
		});

		__define("./apply.cjs", (module, exports, require) => {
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
		});

		__define("./icons.cjs", (module, exports, require) => {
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
		});

		__define("./output.cjs", (module, exports, require) => {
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
		});

		__define("./pagegrid.cjs", (module, exports, require) => {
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
		});

		__define("./settings.cjs", (module, exports, require) => {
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
		});

		__define("./state.cjs", (module, exports, require) => {
			'use strict';

			/**
			 * 面板的纯逻辑：选页、参数、格式化、本地记住设置。
			 *
			 * 这里不出现 React、不碰 DOM —— 全是可单测的纯函数，顺便当「宿主参数的
			 * 前端镜像」（构造请求体只有一个出口 `buildExportBody`，保证「预览」和
			 * 「导出」用的参数一模一样）。
			 */

			/** 导出模式（与宿主 side MODES 对齐）。 */
			const MODES = [
			    { value: 'pages', label: '逐页导出', hint: '每一页一张图，文件名带页码', icon: 'pages' },
			    { value: 'long', label: '长图合并', hint: '所有页竖排拼成一张超长底图', icon: 'long' },
			    { value: 'sheet2', label: '纸张拼接 2 合 1', hint: '两张并排拼到更大的纸上（A4 → A3、B5 → B4）', icon: 'sheet2' },
			    { value: 'sheet4', label: '纸张拼接 4 合 1', hint: '2×2 拼到更大的纸上（A4 → A2）', icon: 'sheet4' }
			];

			/** 分辨率预设。 */
			const DPI_PRESETS = [96, 150, 200, 300, 600];

			/** 可选纸张（和宿主 paper.cjs 的名字对齐）。 */
			const PAPER_CHOICES = [
			    { value: 'auto', label: '自动（A4→A3、B5→B4、16K→8K…）' },
			    { value: 'A4', label: 'A4' }, { value: 'A3', label: 'A3' }, { value: 'A2', label: 'A2' }, { value: 'A1', label: 'A1' },
			    { value: 'B5', label: 'B5' }, { value: 'B4', label: 'B4' }, { value: 'B3', label: 'B3' },
			    { value: '16K', label: '16 开' }, { value: '8K', label: '8 开' }, { value: '4K', label: '4 开' },
			    { value: '大16K', label: '大 16 开' }, { value: '32K', label: '32 开' },
			    { value: 'Letter', label: 'Letter' }, { value: 'Legal', label: 'Legal' }, { value: 'Tabloid', label: 'Tabloid（11×17）' }
			];

			/** 默认设置。 */
			const DEFAULT_SETTINGS = {
			    mode: 'pages',
			    dpi: 300,
			    format: 'png',
			    quality: 90,
			    background: 'white',
			    target: 'auto',
			    orientation: 'auto',
			    marginMm: 0,
			    gutterMm: 0,
			    gapMm: 0,
			    cropMarks: false,
			    nameTemplate: '',
			    overwrite: false,
			    outDir: '',
			    autoPreview: true
			};

			/** localStorage 键。 */
			const STORAGE_KEY = 'dsh-pdf2image.settings';

			/** 逐页导出的页码补零位数。 */
			function pagePad(total) {
			    return Math.max(3, String(total ?? 0).length);
			}

			/** 模式 → 默认文件名模板（与宿主一致）。 */
			function defaultTemplate(mode) {
			    if (mode === 'long') return '{name}-长图-{pages}页';
			    if (mode === 'sheet2') return '{name}-{sheet}-2合1-{index}';
			    if (mode === 'sheet4') return '{name}-{sheet}-4合1-{index}';
			    return '{name}-p{page}';
			}

			/** 模式 → 模板占位符提示。 */
			function templateHint(mode) {
			    if (mode === 'long') return '{name} 原文件名 · {pages} 总页数 · {dpi} · {date} {time}';
			    if (mode === 'sheet2' || mode === 'sheet4') return '{name} · {sheet} 纸名 · {index} 第几张纸 · {cols}×{rows} · {dpi}';
			    return '{name} · {page} 页码 · {pages} 总页数 · {dpi} · {date} {time}';
			}

			/**
			 * 解析页码范围文本，例如 "1-3, 5, 8-"。
			 * @param text 文本。
			 * @param total 总页数。
			 * @returns {number[]} 页码（升序去重）。
			 */
			function parseRange(text, total) {
			    const pages = new Set();
			    for (const piece of String(text ?? '').split(/[,，、;；\s]+/)) {
			        if (piece === '') continue;
			        const match = /^(\d+)(?:\s*[-–~至]\s*(\d*))?$/.exec(piece.trim());
			        if (match === null) continue;
			        const from = Number(match[1]);
			        const to = match[2] === undefined ? from : (match[2] === '' ? total : Number(match[2]));
			        if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
			        const start = Math.max(1, Math.min(from, to));
			        const end = Math.min(total, Math.max(from, to));
			        for (let page = start; page <= end; page += 1) pages.add(page);
			    }
			    return [...pages].sort((a, b) => a - b);
			}

			/**
			 * 点一下某页之后的选中状态。
			 *
			 * @param selection 当前选中集合。
			 * @param page 被点的页。
			 * @param options.shift 是否按住 Shift（范围选）。
			 * @param options.anchor 上一次点的页（范围选的起点）。
			 * @returns {{selection: Set<number>, anchor: number}} 新状态。
			 */
			function togglePage(selection, page, options = {}) {
			    const next = new Set(selection);
			    const anchor = options.anchor ?? page;
			    if (options.shift === true && anchor !== page) {
			        const from = Math.min(anchor, page);
			        const to = Math.max(anchor, page);
			        for (let index = from; index <= to; index += 1) next.add(index);
			        return { selection: next, anchor };
			    }
			    if (next.has(page)) next.delete(page);
			    else next.add(page);
			    return { selection: next, anchor: page };
			}

			/** 全选。 */
			const selectAll = (total) => new Set(Array.from({ length: total }, (_, index) => index + 1));

			/** 全不选。 */
			const selectNone = () => new Set();

			/** 反选。 */
			function invert(total, selection) {
			    const next = new Set();
			    for (let page = 1; page <= total; page += 1) if (!selection.has(page)) next.add(page);
			    return next;
			}

			/** 奇数页 / 偶数页。 */
			function selectParity(total, parity) {
			    const next = new Set();
			    for (let page = parity === 'odd' ? 1 : 2; page <= total; page += 2) next.add(page);
			    return next;
			}

			/** 升序数组（导出时用）。 */
			const sortedSelection = (selection) => [...selection].sort((a, b) => a - b);

			/**
			 * 构造请求体（预览/计划/导出共用一个出口）。
			 * @param options.doc 文档。
			 * @param options.selection 选中集合。
			 * @param options.settings 设置。
			 * @returns {object} 请求体。
			 */
			function buildExportBody(options) {
			    const { doc, selection, settings } = options;
			    const pages = sortedSelection(selection);
			    const body = {
			        doc: doc.id,
			        pages,
			        mode: settings.mode,
			        dpi: settings.dpi,
			        format: settings.format,
			        quality: settings.quality,
			        background: settings.background,
			        target: settings.target,
			        orientation: settings.orientation,
			        marginMm: settings.marginMm,
			        gutterMm: settings.gutterMm,
			        gapMm: settings.gapMm,
			        cropMarks: settings.cropMarks,
			        overwrite: settings.overwrite
			    };
			    if (typeof settings.nameTemplate === 'string' && settings.nameTemplate.trim() !== '') {
			        body.nameTemplate = settings.nameTemplate.trim();
			    }
			    if (typeof settings.outDir === 'string' && settings.outDir.trim() !== '') {
			        body.outDir = settings.outDir.trim();
			    } else {
			        body.outDir = doc.dir;
			    }
			    return body;
			}

			/** 读本地记住的设置。 */
			function loadSettings(storage) {
			    try {
			        const raw = storage?.getItem(STORAGE_KEY);
			        if (raw === null || raw === undefined || raw === '') return { ...DEFAULT_SETTINGS };
			        const parsed = JSON.parse(raw);
			        return normalizeSettings(parsed);
			    } catch {
			        return { ...DEFAULT_SETTINGS };
			    }
			}

			/** 写本地设置。 */
			function saveSettings(storage, settings) {
			    try {
			        storage?.setItem(STORAGE_KEY, JSON.stringify(settings));
			    } catch {
			        /* 隐私模式等场景忽略 */
			    }
			}

			/**
			 * 把任意对象规整成合法设置（本地存的东西可能是旧版本）。
			 * @param patch 补丁。
			 * @returns {object} 完整设置。
			 */
			function normalizeSettings(patch) {
			    const merged = { ...DEFAULT_SETTINGS, ...(patch ?? {}) };
			    const modes = new Set(MODES.map((mode) => mode.value));
			    if (!modes.has(merged.mode)) merged.mode = DEFAULT_SETTINGS.mode;
			    merged.dpi = clamp(Math.round(Number(merged.dpi) || DEFAULT_SETTINGS.dpi), 24, 1200);
			    merged.format = merged.format === 'jpg' ? 'jpg' : 'png';
			    merged.quality = clamp(Math.round(Number(merged.quality) || 90), 1, 100);
			    if (!['white', 'black', 'transparent'].includes(merged.background)) merged.background = 'white';
			    if (merged.format === 'jpg' && merged.background === 'transparent') merged.background = 'white';
			    if (merged.mode !== 'pages' && merged.format === 'jpg') merged.format = 'png';
			    if (!['auto', 'portrait', 'landscape'].includes(merged.orientation)) merged.orientation = 'auto';
			    if (typeof merged.target !== 'string' || merged.target === '') merged.target = 'auto';
			    merged.marginMm = clamp(Number(merged.marginMm) || 0, 0, 100);
			    merged.gutterMm = clamp(Number(merged.gutterMm) || 0, 0, 100);
			    merged.gapMm = clamp(Number(merged.gapMm) || 0, 0, 100);
			    merged.cropMarks = merged.cropMarks === true;
			    merged.overwrite = merged.overwrite === true;
			    merged.autoPreview = merged.autoPreview !== false;
			    merged.nameTemplate = typeof merged.nameTemplate === 'string' ? merged.nameTemplate : '';
			    merged.outDir = typeof merged.outDir === 'string' ? merged.outDir : '';
			    return merged;
			}

			/** 夹取数字。 */
			function clamp(value, min, max) {
			    return Math.max(min, Math.min(max, value));
			}

			/** 字节数 → 人话。 */
			function formatBytes(bytes) {
			    const value = Number(bytes);
			    if (!Number.isFinite(value) || value <= 0) return '—';
			    if (value < 1024) return `${value} B`;
			    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
			    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
			    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
			}

			/** 像素尺寸 → 人话。 */
			function formatDims(width, height) {
			    if (!Number.isFinite(width) || !Number.isFinite(height)) return '—';
			    return `${width} × ${height} px`;
			}

			/** 毫秒 → 人话。 */
			function formatDuration(ms) {
			    const value = Number(ms);
			    if (!Number.isFinite(value) || value < 0) return '—';
			    if (value < 1000) return `${Math.round(value)} ms`;
			    if (value < 60000) return `${(value / 1000).toFixed(1)} s`;
			    return `${Math.floor(value / 60000)} 分 ${Math.round((value % 60000) / 1000)} 秒`;
			}

			/** 页尺寸（点）→ 毫米文本。 */
			function formatMm(size) {
			    if (size === null || size === undefined) return '';
			    const toMm = (pt) => Math.round((pt * 25.4) / 72);
			    return `${toMm(size.w)} × ${toMm(size.h)} mm`;
			}

			/** 页码集合 → 人话摘要。 */
			function describeSelection(selection, total) {
			    const pages = sortedSelection(selection);
			    if (pages.length === 0) return '还没选页';
			    if (pages.length === total) return `全部 ${total} 页`;
			    const ranges = [];
			    let start = pages[0];
			    let previous = pages[0];
			    for (const page of pages.slice(1)) {
			        if (page === previous + 1) {
			            previous = page;
			            continue;
			        }
			        ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
			        start = page;
			        previous = page;
			    }
			    ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
			    return `${pages.length} 页（${ranges.join('、')}）`;
			}

			/**
			 * 粗略估计导出体积：有预览就拿预览的「字节/像素」当压缩比，没有就用经验值。
			 * @param options.plan 计划。
			 * @param options.previewBytes 预览图字节。
			 * @param options.previewPixels 预览图像素。
			 * @returns {{bytes: number, approximate: boolean}} 估计。
			 */
			function estimateBytes(options) {
			    const plan = options.plan;
			    if (plan === null || plan === undefined || !Number.isFinite(plan.totalPixels)) {
			        return { bytes: 0, approximate: true };
			    }
			    let ratio = 0.08;
			    let approximate = true;
			    if (Number.isFinite(options.previewBytes) && Number.isFinite(options.previewPixels) && options.previewPixels > 0) {
			        ratio = options.previewBytes / options.previewPixels;
			        approximate = false;
			    }
			    return { bytes: Math.round(plan.totalPixels * ratio), approximate };
			}

			module.exports = {
			    MODES,
			    DPI_PRESETS,
			    PAPER_CHOICES,
			    DEFAULT_SETTINGS,
			    STORAGE_KEY,
			    pagePad,
			    defaultTemplate,
			    templateHint,
			    parseRange,
			    togglePage,
			    selectAll,
			    selectNone,
			    invert,
			    selectParity,
			    sortedSelection,
			    buildExportBody,
			    loadSettings,
			    saveSettings,
			    normalizeSettings,
			    clamp,
			    formatBytes,
			    formatDims,
			    formatDuration,
			    formatMm,
			    describeSelection,
			    estimateBytes
			};
		});

		__define("./styles.cjs", (module, exports, require) => {
			'use strict';

			/**
			 * 面板样式：随插件生命周期挂载/卸载。
			 *
			 * 布局约定：
			 *   .p2i-root      吸附高度、自己不滚
			 *   .p2i-body      左（页面网格）+ 右（设置与预览）两栏；窄面板自动堆叠
			 *   .p2i-scroll    唯一纵向滚动容器
			 *
			 * 颜色全部走 DSH 的主题变量（`--dsh-*` 优先、`--dsw-*` 兜底），深浅色自动跟随。
			 */

			const STYLE_ID = 'dsh-pdf2image-styles';

			const STYLES = `
			.p2i-root {
			  --p2i-fg: var(--dsh-text-primary, var(--dsw-alias-label-primary, inherit));
			  --p2i-fg-dim: var(--dsh-text-secondary, var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 72%, transparent)));
			  --p2i-fg-faint: var(--dsh-text-tertiary, var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 52%, transparent)));
			  --p2i-border: var(--dsh-border-subtle, var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28)));
			  --p2i-border-strong: var(--dsh-border, var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.45)));
			  --p2i-surface: var(--dsh-surface-subtle, var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06)));
			  --p2i-surface-2: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
			  --p2i-hover: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
			  --p2i-accent: var(--dsh-accent, var(--dsw-alias-state-business-primary, #4c8dff));
			  --p2i-danger: var(--dsh-danger, var(--dsw-alias-state-error-primary, #e5484d));
			  --p2i-success: var(--dsh-success, var(--dsw-alias-state-success-primary, #30a46c));
			  --p2i-warn: var(--dsw-alias-state-warn-primary, #f5a524);
			  --p2i-radius: var(--dsh-radius-md, var(--dsw-radius-md, 8px));
			  --p2i-radius-sm: var(--dsh-radius-sm, var(--dsw-radius-sm, 6px));
			  display: flex;
			  flex-direction: column;
			  min-height: 0;
			  height: 100%;
			  flex: 1 1 auto;
			  overflow: hidden;
			  font-size: 13px;
			  color: var(--p2i-fg);
			  container-type: inline-size;
			}

			/* —— 顶部工具栏 —— */
			.p2i-toolbar {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  flex-wrap: wrap;
			  padding: 7px 9px;
			  border-bottom: 1px solid var(--p2i-border);
			  background: var(--p2i-surface);
			}
			.p2i-spacer { flex: 1 1 auto; }
			.p2i-file {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  min-width: 0;
			  max-width: 46%;
			}
			.p2i-file-name {
			  font-weight: 600;
			  white-space: nowrap;
			  overflow: hidden;
			  text-overflow: ellipsis;
			}
			.p2i-file-meta { color: var(--p2i-fg-faint); font-size: 11.5px; white-space: nowrap; }

			/* —— 按钮 —— */
			.p2i-btn {
			  display: inline-flex;
			  align-items: center;
			  gap: 5px;
			  padding: 4px 9px;
			  border-radius: var(--p2i-radius-sm);
			  border: 1px solid var(--p2i-border);
			  background: transparent;
			  color: var(--p2i-fg);
			  font: inherit;
			  font-size: 12.5px;
			  line-height: 1.5;
			  cursor: pointer;
			  white-space: nowrap;
			  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
			}
			.p2i-btn:hover:not(:disabled) { background: var(--p2i-hover); }
			.p2i-btn:disabled { opacity: 0.45; cursor: not-allowed; }
			.p2i-btn.primary {
			  background: var(--p2i-accent);
			  border-color: transparent;
			  color: #fff;
			  font-weight: 600;
			}
			.p2i-btn.primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--p2i-accent); }
			.p2i-btn.danger { color: var(--p2i-danger); border-color: color-mix(in srgb, var(--p2i-danger) 45%, transparent); }
			.p2i-btn.ghost { border-color: transparent; }
			.p2i-btn.ghost:hover:not(:disabled) { background: var(--p2i-hover); }
			.p2i-btn.tiny { padding: 2px 6px; font-size: 11.5px; }

			/* —— 主体两栏：页面预览 1 份 : 导出设置与导出 2 份 —— */
			.p2i-body {
			  display: grid;
			  grid-template-columns: minmax(180px, 1fr) minmax(0, 2fr);
			  min-height: 0;
			  flex: 1 1 auto;
			  overflow: hidden;
			}
			.p2i-col { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
			.p2i-col.right { border-left: 1px solid var(--p2i-border); background: var(--p2i-surface); }
			/*
			 * 右栏宽裕（主区整页打开、或拉宽了侧边栏）时，把设置区排成两列 ——
			 * 1:2 分栏之后右栏本来就更宽，竖向一长条反而更难找。
			 * 用 CSS 多列（不是 grid）：各段高度不一样，多列是「瀑布」，不会留一排空洞。
			 */
			@container (min-width: 700px) {
			  .p2i-pane { display: block; columns: 2; column-gap: 9px; }
			  .p2i-pane > * { break-inside: avoid; margin-bottom: 9px; }
			}
			/* 面板太窄（右侧栏默认宽度）：上下堆叠，且按 1:2 给高度（预览 1、设置与导出 2）。 */
			@container (max-width: 660px) {
			  .p2i-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(0, 2fr); }
			  .p2i-col.right { border-left: none; border-top: 1px solid var(--p2i-border); }
			}

			/* —— 页面网格 —— */
			.p2i-gridbar {
			  display: flex;
			  align-items: center;
			  gap: 5px;
			  flex-wrap: wrap;
			  padding: 6px 9px;
			  border-bottom: 1px solid var(--p2i-border);
			}
			.p2i-count { color: var(--p2i-fg-faint); font-size: 11.5px; }
			.p2i-scroll { overflow: auto; min-height: 0; flex: 1 1 auto; padding: 9px; }
			.p2i-grid {
			  display: grid;
			  /* 左栏只占 1/3，卡片也得跟着瘦：一行至少放得下两张 */
			  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
			  gap: 7px;
			}
			.p2i-page {
			  position: relative;
			  display: flex;
			  flex-direction: column;
			  gap: 4px;
			  padding: 5px;
			  border-radius: var(--p2i-radius);
			  border: 1.5px solid var(--p2i-border);
			  background: var(--p2i-surface-2);
			  cursor: pointer;
			  user-select: none;
			  transition: border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
			}
			.p2i-page:hover { border-color: var(--p2i-border-strong); }
			.p2i-page.selected {
			  border-color: var(--p2i-accent);
			  box-shadow: 0 0 0 1px var(--p2i-accent) inset, 0 2px 10px color-mix(in srgb, var(--p2i-accent) 26%, transparent);
			}
			.p2i-page.anchor { border-style: dashed; }
			.p2i-thumb {
			  position: relative;
			  display: block;
			  width: 100%;
			  aspect-ratio: 3 / 4;
			  border-radius: var(--p2i-radius-sm);
			  overflow: hidden;
			  background: #fff;
			  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
			}
			.p2i-thumb img { display: block; width: 100%; height: 100%; object-fit: contain; background: #fff; }
			.p2i-thumb.skeleton { background: linear-gradient(100deg, var(--p2i-surface) 30%, var(--p2i-hover) 50%, var(--p2i-surface) 70%); background-size: 220% 100%; animation: p2i-shimmer 1.3s linear infinite; }
			.p2i-page-label {
			  display: flex;
			  align-items: center;
			  justify-content: space-between;
			  gap: 4px;
			  font-size: 11px;
			  color: var(--p2i-fg-dim);
			}
			.p2i-index { font-variant-numeric: tabular-nums; font-weight: 600; }
			.p2i-badge {
			  position: absolute;
			  top: 8px;
			  left: 8px;
			  width: 18px;
			  height: 18px;
			  border-radius: 50%;
			  display: flex;
			  align-items: center;
			  justify-content: center;
			  background: rgba(0, 0, 0, 0.42);
			  color: #fff;
			  font-size: 11px;
			  border: 1.5px solid rgba(255, 255, 255, 0.75);
			}
			.p2i-page.selected .p2i-badge { background: var(--p2i-accent); border-color: #fff; }

			/* —— 设置区 —— */
			.p2i-pane { padding: 9px; display: flex; flex-direction: column; gap: 9px; }
			.p2i-section {
			  border: 1px solid var(--p2i-border);
			  border-radius: var(--p2i-radius);
			  background: var(--p2i-surface-2);
			  overflow: hidden;
			}
			.p2i-section > header {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  padding: 6px 9px;
			  font-size: 12px;
			  font-weight: 600;
			  color: var(--p2i-fg-dim);
			  border-bottom: 1px solid var(--p2i-border);
			  background: var(--p2i-surface);
			}
			.p2i-section > div { padding: 9px; display: flex; flex-direction: column; gap: 8px; }
			.p2i-row { display: flex; align-items: center; gap: 8px; }
			.p2i-row.between { justify-content: space-between; }
			.p2i-row.wrap { flex-wrap: wrap; }
			.p2i-label { color: var(--p2i-fg-dim); font-size: 12px; min-width: 62px; }
			.p2i-hint { color: var(--p2i-fg-faint); font-size: 11.5px; line-height: 1.5; }
			.p2i-input, .p2i-select {
			  flex: 1 1 auto;
			  min-width: 0;
			  padding: 3px 6px;
			  border-radius: var(--p2i-radius-sm);
			  border: 1px solid var(--p2i-border);
			  background: transparent;
			  color: var(--p2i-fg);
			  font: inherit;
			  font-size: 12.5px;
			}
			.p2i-input:focus, .p2i-select:focus { outline: 1px solid var(--p2i-accent); border-color: var(--p2i-accent); }
			.p2i-number { width: 62px; flex: 0 0 auto; text-align: right; }
			.p2i-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
			.p2i-mode {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  padding: 6px 7px;
			  border-radius: var(--p2i-radius-sm);
			  border: 1px solid var(--p2i-border);
			  background: transparent;
			  color: var(--p2i-fg);
			  font: inherit;
			  font-size: 12px;
			  cursor: pointer;
			  text-align: left;
			}
			.p2i-mode:hover { background: var(--p2i-hover); }
			.p2i-mode.active { border-color: var(--p2i-accent); background: color-mix(in srgb, var(--p2i-accent) 14%, transparent); font-weight: 600; }
			.p2i-seg { display: inline-flex; border: 1px solid var(--p2i-border); border-radius: var(--p2i-radius-sm); overflow: hidden; }
			.p2i-seg button {
			  padding: 3px 8px;
			  border: none;
			  border-right: 1px solid var(--p2i-border);
			  background: transparent;
			  color: var(--p2i-fg);
			  font: inherit;
			  font-size: 12px;
			  cursor: pointer;
			}
			.p2i-seg button:last-child { border-right: none; }
			.p2i-seg button:hover { background: var(--p2i-hover); }
			.p2i-seg button.active { background: var(--p2i-accent); color: #fff; font-weight: 600; }
			.p2i-switch { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--p2i-fg-dim); cursor: pointer; }
			.p2i-switch input { accent-color: var(--p2i-accent); }
			.p2i-paper {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  padding: 6px 8px;
			  border-radius: var(--p2i-radius-sm);
			  background: color-mix(in srgb, var(--p2i-accent) 12%, transparent);
			  color: var(--p2i-fg);
			  font-size: 12px;
			  line-height: 1.5;
			}

			/* —— 预览 —— */
			.p2i-preview {
			  border: 1px solid var(--p2i-border);
			  border-radius: var(--p2i-radius);
			  overflow: hidden;
			  background: var(--p2i-surface-2);
			}
			.p2i-preview-head {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  padding: 6px 9px;
			  border-bottom: 1px solid var(--p2i-border);
			  background: var(--p2i-surface);
			  font-size: 12px;
			  font-weight: 600;
			  color: var(--p2i-fg-dim);
			}
			.p2i-preview-body {
			  max-height: 60vh;
			  overflow: auto;
			  padding: 9px;
			  /* 这里**不能**用 flex 居中：flex 的 align-items: stretch 会把 <img> 撑到
			     行的交叉尺寸（图片的固有高度），而宽度又被 max-width 夹住 —— 结果是
			     「宽按容器缩、高按原图算」，预览图就变形了。用块级 + text-align 居中。 */
			  text-align: center;
			  background:
			    linear-gradient(45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%) 0 0 / 16px 16px,
			    linear-gradient(-45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%) 0 8px / 16px 16px,
			    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%) 8px -8px / 16px 16px,
			    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%) -8px 0 / 16px 16px;
			}
			.p2i-preview-body img {
			  display: inline-block;
			  width: auto;
			  height: auto;
			  max-width: 100%;
			  /* 两个方向都夹住 → 浏览器按原比例缩放，整张（哪怕两万像素高的长图）一眼看全 */
			  max-height: 62vh;
			  /* object-fit 只是保险：正常情况下 max-width/height + auto 就已经等比缩放了 */
			  object-fit: contain;
			  vertical-align: top;
			  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.2);
			  background: #fff;
			}
			/* 「原尺寸」档：不夹高度，按真实像素显示，容器里滚动着看细节 */
			.p2i-preview-body.actual img { max-height: none; }
			.p2i-preview-note { padding: 0 9px 8px; text-align: center; }
			/* 多张纸时的缩略条：点哪张，上面就看哪张 */
			.p2i-preview-strip {
			  display: grid;
			  grid-template-columns: repeat(auto-fill, minmax(62px, 1fr));
			  gap: 6px;
			  padding: 0 9px 9px;
			  max-height: 172px;
			  overflow: auto;
			}
			.p2i-preview-strip button {
			  padding: 0;
			  border: 1.5px solid var(--p2i-border);
			  border-radius: var(--p2i-radius-sm);
			  background: #fff;
			  color: var(--p2i-fg-dim);
			  cursor: pointer;
			  overflow: hidden;
			  display: flex;
			  flex-direction: column;
			  font: inherit;
			}
			.p2i-preview-strip button:hover { border-color: var(--p2i-border-strong); }
			.p2i-preview-strip button.active { border-color: var(--p2i-accent); box-shadow: 0 0 0 1px var(--p2i-accent); }
			.p2i-preview-strip img { display: block; width: 100%; height: auto; background: #fff; }
			.p2i-preview-strip span { font-size: 10px; line-height: 1.4; color: var(--p2i-fg-faint); }
			.p2i-preview-empty { padding: 22px 10px; text-align: center; color: var(--p2i-fg-faint); font-size: 12px; }
			.p2i-stats { display: flex; flex-direction: column; gap: 3px; padding: 8px 9px; font-size: 12px; }
			.p2i-stat { display: flex; align-items: baseline; gap: 6px; }
			.p2i-stat b { font-weight: 600; font-variant-numeric: tabular-nums; }
			.p2i-stat span { color: var(--p2i-fg-faint); }
			.p2i-path { word-break: break-all; font-size: 11.5px; color: var(--p2i-fg-dim); }
			.p2i-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

			/* —— 进度 / 结果 —— */
			.p2i-progress { display: flex; flex-direction: column; gap: 5px; }
			.p2i-bar { height: 6px; border-radius: 999px; background: var(--p2i-hover); overflow: hidden; }
			.p2i-bar > i { display: block; height: 100%; background: var(--p2i-accent); transition: width 200ms ease; }
			.p2i-result { display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow: auto; }
			.p2i-result-item {
			  display: flex;
			  align-items: center;
			  gap: 6px;
			  padding: 4px 6px;
			  border-radius: var(--p2i-radius-sm);
			  background: var(--p2i-surface-2);
			  font-size: 12px;
			}
			.p2i-result-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
			.p2i-result-size { color: var(--p2i-fg-faint); font-size: 11.5px; font-variant-numeric: tabular-nums; }
			.p2i-error {
			  display: flex;
			  gap: 6px;
			  align-items: flex-start;
			  padding: 7px 9px;
			  border-radius: var(--p2i-radius-sm);
			  background: color-mix(in srgb, var(--p2i-danger) 14%, transparent);
			  color: var(--p2i-fg);
			  font-size: 12px;
			  line-height: 1.5;
			}
			.p2i-error svg { color: var(--p2i-danger); flex: 0 0 auto; margin-top: 1px; }
			.p2i-ok { background: color-mix(in srgb, var(--p2i-success) 14%, transparent); }
			.p2i-ok svg { color: var(--p2i-success); }

			/* —— 拖拽上传 —— */
			.p2i-drop {
			  position: absolute;
			  inset: 0;
			  z-index: 20;
			  display: flex;
			  flex-direction: column;
			  align-items: center;
			  justify-content: center;
			  gap: 8px;
			  background: color-mix(in srgb, var(--p2i-accent) 18%, rgba(0, 0, 0, 0.55));
			  color: #fff;
			  font-size: 14px;
			  font-weight: 600;
			  pointer-events: none;
			}
			.p2i-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 34px 18px; text-align: center; color: var(--p2i-fg-dim); }
			.p2i-empty h3 { margin: 0; font-size: 14px; color: var(--p2i-fg); }
			.p2i-empty p { margin: 0; font-size: 12px; line-height: 1.6; color: var(--p2i-fg-faint); max-width: 340px; }
			.p2i-empty .p2i-btn { font-size: 13px; padding: 6px 12px; }

			/* —— 转圈 —— */
			.p2i-spinner {
			  display: inline-block;
			  width: 13px;
			  height: 13px;
			  border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
			  border-top-color: currentColor;
			  border-radius: 50%;
			  animation: p2i-spin 0.7s linear infinite;
			}
			@keyframes p2i-spin { to { transform: rotate(360deg); } }
			@keyframes p2i-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }

			/* —— 窄面板下更紧凑 —— */
			@container (max-width: 560px) {
			  .p2i-grid { grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; }
			  .p2i-label { min-width: 52px; }
			  .p2i-modes { grid-template-columns: 1fr; }
			}
			`;

			/**
			 * 挂样式表（幂等：已存在就跳过）。
			 * @returns {Function} 卸载函数。
			 */
			function installStyles() {
			    if (typeof document === 'undefined') return () => {};
			    if (document.getElementById(STYLE_ID) !== null) return () => {};
			    const style = document.createElement('style');
			    style.id = STYLE_ID;
			    style.textContent = STYLES;
			    document.head.appendChild(style);
			    return () => {
			        const existing = document.getElementById(STYLE_ID);
			        if (existing !== null) existing.remove();
			    };
			}

			module.exports = { STYLE_ID, STYLES, installStyles };
		});

		__define("./ui.cjs", (module, exports, require) => {
			'use strict';

			/**
			 * PDF 转图片工作台：把所有零件装成一个面板。
			 *
			 *   ┌ 工具栏：文件名 / 换 PDF / 上传 / 选中摘要 / 引擎版本 ┐
			 *   ├ 左：页面网格（懒加载缩略图 + 勾选）┆ 右：设置 + 导出预览 + 导出 ┤
			 *   └ 底部提示条（成功 / 失败）                              ┘
			 *
			 * 同一个组件同时用于右侧栏标签页与主区整页，所以宽度自适应（窄的时候右栏
			 * 会折到下面）。所有渲染都在本机 Ghostscript 里跑，这里只负责界面与编排。
			 */

			const React = require('react');
			const api = require('./api.cjs');
			const state = require('./state.cjs');
			const icons = require('./icons.cjs');
			const { PageGrid } = require('./pagegrid.cjs');
			const { SettingsPane } = require('./settings.cjs');
			const { PreviewPane, ExportPane } = require('./output.cjs');

			const h = React.createElement;

			/** 面板标题。 */
			const TITLE = 'PDF 转图片';

			/** 一次要多少张缩略图（宿主一次 gs 跑一段连续页，批太小会浪费进程启动）。 */
			const THUMB_BATCH = 12;

			/** 设置变化到重算「导出计划」的防抖。 */
			const PLAN_DEBOUNCE_MS = 260;

			/** 设置变化到重出「导出预览」的防抖（预览要真渲染，等久一点）。 */
			const PREVIEW_DEBOUNCE_MS = 700;

			/** 任务轮询间隔。 */
			const POLL_MS = 400;

			/** 缩略图目标宽度。 */
			const THUMB_WIDTH = 220;

			/**
			 * 把宿主给的预览结构规整成面板用的：每张图都带绝对地址。
			 * @param payload 宿主返回的预览。
			 * @returns {object} 面板用的预览。
			 */
			function normalizePreview(payload) {
			    const files = Array.isArray(payload.files) ? payload.files : [];
			    return {
			        files: files.map((file) => ({
			            url: api.cacheUrl(file.url),
			            file: file.file ?? null,
			            filePath: file.filePath ?? null,
			            width: file.width ?? 0,
			            height: file.height ?? 0,
			            pages: Array.isArray(file.pages) ? file.pages : [],
			            index: file.index ?? 1
			        })),
			        kind: payload.kind ?? null,
			        sheets: payload.sheets ?? null,
			        pages: payload.pages ?? null,
			        previewPages: payload.previewPages ?? null,
			        partial: payload.partial === true,
			        partialNote: payload.partialNote ?? null,
			        width: payload.width ?? 0,
			        height: payload.height ?? 0,
			        bytes: payload.bytes ?? 0
			    };
			}

			/** 取 localStorage（拿不到就算了）。 */
			function safeStorage() {
			    try {
			        return typeof localStorage === 'undefined' ? null : localStorage;
			    } catch {
			        return null;
			    }
			}

			/**
			 * PDF 转图片工作台。
			 * @param props 插槽标准 props（右侧栏会额外送 sessionId / inputActions，这里用不到）。
			 * @returns React 元素。
			 */
			function Pdf2ImageWorkbench(props) {
			    const [status, setStatus] = React.useState(null);
			    const [doc, setDoc] = React.useState(null);
			    const [thumbs, setThumbs] = React.useState(() => new Map());
			    const [selection, setSelection] = React.useState(() => new Set());
			    const [anchor, setAnchor] = React.useState(null);
			    const [rangeText, setRangeText] = React.useState('');
			    const [settings, setSettings] = React.useState(() => state.loadSettings(safeStorage()));
			    const [plan, setPlan] = React.useState(null);
			    const [planError, setPlanError] = React.useState(null);
			    const [preview, setPreview] = React.useState(null);
			    const [previewError, setPreviewError] = React.useState(null);
			    const [previewTask, setPreviewTask] = React.useState(null);
			    const [exportTask, setExportTask] = React.useState(null);
			    const [result, setResult] = React.useState(null);
			    const [notice, setNotice] = React.useState(null);
			    const [busy, setBusy] = React.useState(false);
			    const [uploadRatio, setUploadRatio] = React.useState(null);
			    const [pathInput, setPathInput] = React.useState('');
			    const [dropActive, setDropActive] = React.useState(false);

			    const docRef = React.useRef(doc);
			    const thumbsRef = React.useRef(thumbs);
			    const queueRef = React.useRef(new Set());
			    const inflightRef = React.useRef(false);
			    const fileInputRef = React.useRef(null);
			    docRef.current = doc;
			    thumbsRef.current = thumbs;

			    /** 请求体只有一个出口：计划、预览、导出用的是同一份参数。 */
			    const body = React.useMemo(
			        () => (doc === null || selection.size === 0 ? null : state.buildExportBody({ doc, selection, settings })),
			        [doc, selection, settings]
			    );
			    const bodyKey = body === null ? '' : JSON.stringify(body);

			    // ———————————————— 引擎自检 ————————————————
			    React.useEffect(() => {
			        let alive = true;
			        api.status().then((payload) => {
			            if (alive) setStatus(payload);
			        }).catch((error) => {
			            if (alive) setStatus({ ok: false, error: error.message });
			        });
			        return () => {
			            alive = false;
			        };
			    }, []);

			    // ———————————————— 设置落盘 ————————————————
			    React.useEffect(() => {
			        state.saveSettings(safeStorage(), settings);
			    }, [settings]);

			    // ———————————————— 导出计划（只算不渲染，快，防抖短） ————————————————
			    React.useEffect(() => {
			        if (body === null) {
			            setPlan(null);
			            setPlanError(null);
			            return () => {};
			        }
			        let alive = true;
			        const timer = setTimeout(() => {
			            api.plan(body).then((payload) => {
			                if (!alive) return;
			                setPlan(payload.plan);
			                setPlanError(null);
			            }).catch((error) => {
			                if (!alive) return;
			                setPlan(null);
			                setPlanError(error.message);
			            });
			        }, PLAN_DEBOUNCE_MS);
			        return () => {
			            alive = false;
			            clearTimeout(timer);
			        };
			    }, [bodyKey]);

			    // ———————————————— 缩略图：按视口懒加载 ————————————————
			    const pumpThumbs = React.useCallback(() => {
			        if (inflightRef.current) return;
			        const current = docRef.current;
			        if (current === null) return;
			        const queued = [...queueRef.current].filter((page) => !thumbsRef.current.has(page));
			        if (queued.length === 0) {
			            queueRef.current.clear();
			            return;
			        }
			        const batch = queued.sort((a, b) => a - b).slice(0, THUMB_BATCH);
			        for (const page of batch) queueRef.current.delete(page);
			        inflightRef.current = true;
			        api.thumbs({ doc: current.id, pages: batch, width: THUMB_WIDTH }).then((payload) => {
			            if (docRef.current === null || docRef.current.id !== current.id) return;
			            setThumbs((previous) => {
			                const next = new Map(previous);
			                for (const page of payload.pages) {
			                    next.set(page.page, { url: api.cacheUrl(page.url), width: page.width, height: page.height });
			                }
			                return next;
			            });
			        }).catch((error) => {
			            setNotice({ kind: 'error', text: `缩略图取不出来：${error.message}` });
			        }).then(() => {
			            inflightRef.current = false;
			            /** 还有排队就接着跑（串行，别把 gs 排满）。 */
			            if (queueRef.current.size > 0) setTimeout(pumpThumbs, 0);
			        });
			    }, []);

			    const needPages = React.useCallback((pages) => {
			        let added = false;
			        for (const page of pages) {
			            if (thumbsRef.current.has(page) || queueRef.current.has(page)) continue;
			            queueRef.current.add(page);
			            added = true;
			        }
			        if (added) pumpThumbs();
			    }, [pumpThumbs]);

			    // ———————————————— 预览任务轮询 ————————————————
			    React.useEffect(() => {
			        if (previewTask === null || previewTask.status !== 'running') return () => {};
			        const timer = setInterval(() => {
			            api.task(previewTask.id).then((payload) => setPreviewTask(payload.task)).catch(() => {});
			        }, POLL_MS);
			        return () => clearInterval(timer);
			    }, [previewTask === null ? '' : previewTask.id, previewTask?.status]);

			    React.useEffect(() => {
			        if (previewTask === null) return;
			        if (previewTask.status === 'done' && previewTask.result !== null) {
			            const info = previewTask.result;
			            setPreview(normalizePreview(info));
			            setPreviewError(null);
			        } else if (previewTask.status === 'error') {
			            setPreviewError(previewTask.error?.message ?? '预览失败');
			        } else if (previewTask.status === 'cancelled') {
			            setPreviewError('预览已取消');
			        }
			    }, [previewTask === null ? '' : previewTask.id, previewTask?.status]);

			    // ———————————————— 导出任务轮询 ————————————————
			    React.useEffect(() => {
			        if (exportTask === null || exportTask.status !== 'running') return () => {};
			        const timer = setInterval(() => {
			            api.task(exportTask.id).then((payload) => setExportTask(payload.task)).catch(() => {});
			        }, POLL_MS);
			        return () => clearInterval(timer);
			    }, [exportTask === null ? '' : exportTask.id, exportTask?.status]);

			    React.useEffect(() => {
			        if (exportTask === null) return;
			        if (exportTask.status === 'done' && exportTask.result !== null) {
			            setResult(exportTask.result);
			            setNotice({
			                kind: 'ok',
			                text: `导出完成：${exportTask.result.files.length} 个文件，共 ${state.formatBytes(exportTask.result.summary.totalBytes)}`
			            });
			        } else if (exportTask.status === 'error') {
			            setNotice({ kind: 'error', text: `导出失败：${exportTask.error?.message ?? '未知错误'}` });
			        } else if (exportTask.status === 'cancelled') {
			            setNotice({ kind: 'info', text: '导出已取消（已经写出的文件会留下）' });
			        }
			    }, [exportTask === null ? '' : exportTask.id, exportTask?.status]);

			    /** 提示条自动消失（失败的不自动消失，得让人看见）。 */
			    React.useEffect(() => {
			        if (notice === null || notice.kind === 'error') return () => {};
			        const timer = setTimeout(() => setNotice(null), 6000);
			        return () => clearTimeout(timer);
			    }, [notice]);

			    // ———————————————— 动作 ————————————————
			    /** 换一份文档：选中全部页，清掉旧的预览与结果。 */
			    const adoptDoc = React.useCallback((nextDoc) => {
			        docRef.current = nextDoc;
			        thumbsRef.current = new Map();
			        queueRef.current = new Set();
			        inflightRef.current = false;
			        setDoc(nextDoc);
			        setThumbs(new Map());
			        setSelection(state.selectAll(nextDoc.pages));
			        setAnchor(1);
			        setRangeText('');
			        setPlan(null);
			        setPlanError(null);
			        setPreview(null);
			        setPreviewError(null);
			        setPreviewTask(null);
			        setExportTask(null);
			        setResult(null);
			        setNotice({ kind: 'ok', text: `已打开《${nextDoc.name}》，共 ${nextDoc.pages} 页（已全选）` });
			    }, []);

			    /** 弹系统对话框选 PDF。 */
			    const chooseFile = React.useCallback(async () => {
			        setBusy(true);
			        try {
			            const picked = await api.pickPdf();
			            if (picked.ok !== true) {
			                if (picked.code !== 'cancelled') setNotice({ kind: 'error', text: picked.message ?? '没选到文件' });
			                return;
			            }
			            const opened = await api.open(picked.path);
			            adoptDoc(opened.doc);
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        } finally {
			            setBusy(false);
			        }
			    }, [adoptDoc]);

			    /** 打开一个手输/粘贴的本机路径。 */
			    const openPath = React.useCallback(async (path) => {
			        if (typeof path !== 'string' || path.trim() === '') return;
			        setBusy(true);
			        try {
			            const opened = await api.open(path.trim());
			            adoptDoc(opened.doc);
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        } finally {
			            setBusy(false);
			        }
			    }, [adoptDoc]);

			    /** 拖拽 / 选择上传。 */
			    const uploadFile = React.useCallback(async (file) => {
			        if (file === undefined || file === null) return;
			        setBusy(true);
			        setUploadRatio(0);
			        try {
			            const uploaded = await api.upload(file, { onProgress: (ratio) => setUploadRatio(ratio) });
			            adoptDoc(uploaded.doc);
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        } finally {
			            setBusy(false);
			            setUploadRatio(null);
			        }
			    }, [adoptDoc]);

			    /** 重出预览。 */
			    const refreshPreview = React.useCallback(async (override) => {
			        const target = override ?? body;
			        if (target === null || target === undefined) return;
			        setPreviewError(null);
			        try {
			            const payload = await api.preview(target);
			            if (payload.cached === true) {
			                setPreview(normalizePreview(payload));
			                setPreviewTask(null);
			                return;
			            }
			            setPreviewTask(payload.task);
			        } catch (error) {
			            setPreviewError(error.message);
			        }
			    }, [bodyKey]);

			    /** 自动预览（设置一变就重出，防抖）。 */
			    React.useEffect(() => {
			        if (body === null || settings.autoPreview !== true) return () => {};
			        let alive = true;
			        const timer = setTimeout(() => {
			            if (alive) refreshPreview(body);
			        }, PREVIEW_DEBOUNCE_MS);
			        return () => {
			            alive = false;
			            clearTimeout(timer);
			        };
			    }, [bodyKey, settings.autoPreview]);

			    /** 开始导出。 */
			    const startExport = React.useCallback(async () => {
			        if (body === null) return;
			        setResult(null);
			        setExportTask(null);
			        setNotice(null);
			        try {
			            const payload = await api.exportPdf(body);
			            setExportTask(payload.task);
			            setNotice({ kind: 'info', text: `已开始导出（${payload.task.total} 步）` });
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        }
			    }, [bodyKey]);

			    /** 取消当前任务（预览或导出）。 */
			    const cancelTask = React.useCallback(async () => {
			        const running = exportTask !== null && exportTask.status === 'running' ? exportTask : previewTask;
			        if (running === null || running === undefined) return;
			        try {
			            await api.cancel(running.id);
			            if (running === exportTask) setExportTask({ ...exportTask, status: 'cancelled' });
			            else setPreviewTask({ ...previewTask, status: 'cancelled' });
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        }
			    }, [exportTask, previewTask]);

			    // ———————————————— 选页 ————————————————
			    const togglePage = React.useCallback((page, shift) => {
			        setSelection((previous) => {
			            const result2 = state.togglePage(previous, page, { shift, anchor: anchor ?? page });
			            setAnchor(result2.anchor);
			            return result2.selection;
			        });
			    }, [anchor]);

			    const gridAction = React.useCallback((action) => {
			        if (doc === null) return;
			        if (action === 'all') setSelection(state.selectAll(doc.pages));
			        else if (action === 'none') setSelection(state.selectNone());
			        else if (action === 'invert') setSelection((previous) => state.invert(doc.pages, previous));
			        else if (action === 'odd') setSelection(state.selectParity(doc.pages, 'odd'));
			        else if (action === 'even') setSelection(state.selectParity(doc.pages, 'even'));
			        else if (action === 'range') {
			            const pages = state.parseRange(rangeText, doc.pages);
			            if (pages.length === 0) {
			                setNotice({ kind: 'error', text: `「${rangeText}」里没有能识别的页码，写法像 1-3,5,8-` });
			                return;
			            }
			            setSelection((previous) => new Set([...previous, ...pages]));
			            setNotice({ kind: 'info', text: `又选中了 ${pages.length} 页` });
			        }
			    }, [doc, rangeText]);

			    // ———————————————— 设置 ————————————————
			    const changeSettings = React.useCallback((patch) => {
			        setSettings((previous) => state.normalizeSettings({ ...previous, ...patch }));
			    }, []);

			    const pickOutDir = React.useCallback(async () => {
			        try {
			            const picked = await api.pickDir(settings.outDir === '' ? doc?.dir : settings.outDir);
			            if (picked.ok === true) changeSettings({ outDir: picked.path });
			            else if (picked.code !== 'cancelled') setNotice({ kind: 'error', text: picked.message ?? '没选到文件夹' });
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        }
			    }, [doc, settings.outDir, changeSettings]);

			    const reveal = React.useCallback(async (path) => {
			        try {
			            await api.reveal(path);
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        }
			    }, []);

			    const openFile = React.useCallback(async (path) => {
			        try {
			            await api.openFile(path);
			        } catch (error) {
			            setNotice({ kind: 'error', text: error.message });
			        }
			    }, []);

			    // ———————————————— 渲染 ————————————————
			    const gsMissing = status !== null && status.ok === true && status.tools !== undefined && status.tools.found !== true;
			    const selectedCount = selection.size;
			    const exportDisabled = doc === null || selectedCount === 0 || gsMissing;
			    const exportReason = doc === null ? '先选一份 PDF' : (selectedCount === 0 ? '左边至少勾一页' : (gsMissing ? '本机没装 Ghostscript' : undefined));

			    const toolbar = h('div', { className: 'p2i-toolbar' },
			        doc === null
			            ? h('span', { className: 'p2i-file-name' }, TITLE)
			            : h('span', { className: 'p2i-file' },
			                h('span', { className: 'p2i-file-name', title: doc.path }, doc.name),
			                h('span', { className: 'p2i-file-meta' },
			                    `${doc.pages} 页 · ${state.formatBytes(doc.size)}`
			                    + `${doc.paper === null || doc.paper === undefined ? '' : ` · ${doc.paper.name}`}`
			                    + `${doc.sizes?.[0] === undefined ? '' : ` · ${state.formatMm(doc.sizes[0])}`}`)),
			        h('span', { className: 'p2i-spacer' }),
			        h('button', { className: 'p2i-btn', disabled: busy, onClick: chooseFile, title: '弹系统对话框挑一个本机 PDF（导出会默认写回它所在的文件夹）' },
			            h(icons.FolderIcon, { size: 13 }), busy && doc === null ? '打开中…' : '选择 PDF'),
			        h('button', { className: 'p2i-btn', disabled: busy, onClick: () => fileInputRef.current?.click(), title: '上传一份 PDF（复制到 ~/.dsh/pdf2image/uploads）' },
			            h(icons.UploadIcon, { size: 13 }), '上传'),
			        h('input', {
			            ref: fileInputRef,
			            type: 'file',
			            accept: 'application/pdf,.pdf',
			            style: { display: 'none' },
			            onChange: (event) => {
			                const file = event.target.files?.[0];
			                event.target.value = '';
			                uploadFile(file);
			            }
			        }),
			        doc === null ? null : h('span', { className: 'p2i-count' }, state.describeSelection(selection, doc.pages)),
			        status !== null && status.ok === true && status.tools !== undefined
			            ? h('span', {
			                className: 'p2i-count',
			                title: `Ghostscript ${status.tools.gsVersion}（${status.tools.gs}）`
			            }, `gs ${status.tools.gsVersion}`)
			            : null);

			    const banners = [];
			    if (gsMissing) {
			        banners.push(h('div', { key: 'gs', className: 'p2i-error' },
			            h(icons.WarnIcon, { size: 14 }),
			            h('span', {}, '本机没找到 Ghostscript（渲染引擎）。装一个就能用了：',
			                h('code', { className: 'p2i-mono' }, ' brew install ghostscript'))));
			    }
			    if (status !== null && status.ok === false) {
			        banners.push(h('div', { key: 'status', className: 'p2i-error' },
			            h(icons.WarnIcon, { size: 14 }), h('span', {}, `宿主接口没连上：${status.error}`)));
			    }
			    if (notice !== null) {
			        banners.push(h('div', { key: 'notice', className: `p2i-error${notice.kind === 'ok' ? ' p2i-ok' : ''}` },
			            notice.kind === 'ok' ? h(icons.CheckIcon, { size: 14 }) : (notice.kind === 'info' ? h(icons.InfoIcon, { size: 14 }) : h(icons.WarnIcon, { size: 14 })),
			            h('span', {}, notice.text)));
			    }
			    if (uploadRatio !== null) {
			        banners.push(h('div', { key: 'upload', className: 'p2i-error p2i-ok' },
			            h(icons.Spinner, { size: 14 }),
			            h('span', {}, `正在上传并解析：${Math.round(uploadRatio * 100)}%`)));
			    }

			    const emptyState = h('div', { className: 'p2i-scroll' },
			        h('div', { className: 'p2i-empty' },
			            h(icons.PanelIcon, { size: 40 }),
			            h('h3', {}, '把 PDF 拖进来，或点「选择 PDF」'),
			            h('p', {}, '本机渲染、本机出图：系统对话框选中的文件按真实路径读取，导出默认写回它所在的文件夹；拖拽上传的文件会复制到 ~/.dsh/pdf2image/uploads。全程不联网。'),
			            h('div', { className: 'p2i-row', style: { maxWidth: '420px', width: '100%' } },
			                h('input', {
			                    className: 'p2i-input p2i-mono',
			                    placeholder: '也可以粘贴本机绝对路径，回车打开',
			                    value: pathInput,
			                    onChange: (event) => setPathInput(event.target.value),
			                    onKeyDown: (event) => {
			                        if (event.key === 'Enter') openPath(pathInput);
			                    }
			                }),
			                h('button', { className: 'p2i-btn', disabled: busy || pathInput.trim() === '', onClick: () => openPath(pathInput) }, '打开')),
			            status !== null && status.ok === true && status.tools !== undefined && status.tools.found === true
			                ? h('p', {}, `引擎就绪：Ghostscript ${status.tools.gsVersion} · ${status.tools.gs}`)
			                : null));

			    const workArea = doc === null
			        ? emptyState
			        : h('div', { className: 'p2i-body' },
			            h(PageGrid, {
			                doc,
			                thumbs,
			                selection,
			                anchor,
			                rangeText,
			                onRangeText: setRangeText,
			                onToggle: togglePage,
			                onAction: gridAction,
			                onNeedPages: needPages
			            }),
			            h('div', { className: 'p2i-col right' },
			                h('div', { className: 'p2i-scroll' },
			                    h(SettingsPane, {
			                        settings,
			                        onChange: changeSettings,
			                        doc,
			                        plan,
			                        outDir: settings.outDir === '' ? doc.dir : settings.outDir,
			                        onPickDir: pickOutDir,
			                        onResetDir: () => changeSettings({ outDir: '' })
			                    }),
			                    h(PreviewPane, {
			                        preview,
			                        loading: previewTask !== null && previewTask.status === 'running',
			                        plan,
			                        estimate: state.estimateBytes({
			                            plan,
			                            previewBytes: preview?.bytes,
			                            previewPixels: preview === undefined || preview === null ? undefined : preview.width * preview.height
			                        }),
			                        autoPreview: settings.autoPreview,
			                        error: planError !== null && planError !== undefined ? planError : previewError,
			                        onRefresh: () => refreshPreview(),
			                        onOpenFile: openFile,
			                        onOpenFull: () => {
			                            if (preview !== null && preview !== undefined && typeof window !== 'undefined') window.open(preview.url, '_blank');
			                        }
			                    }),
			                    h(ExportPane, {
			                        task: exportTask,
			                        result,
			                        disabled: exportDisabled,
			                        reason: exportReason,
			                        count: plan === null || plan === undefined ? selectedCount : plan.count,
			                        dpi: settings.dpi,
			                        onExport: startExport,
			                        onCancel: cancelTask,
			                        onReveal: reveal,
			                        onOpenFile: openFile
			                    }))));

			    return h('div', {
			        className: 'p2i-root',
			        onDragOver: (event) => {
			            event.preventDefault();
			            setDropActive(true);
			        },
			        onDragLeave: () => setDropActive(false),
			        onDrop: (event) => {
			            event.preventDefault();
			            setDropActive(false);
			            const files = [...(event.dataTransfer?.files ?? [])];
			            const pdf = files.find((file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf');
			            if (pdf === undefined) {
			                setNotice({ kind: 'error', text: files.length === 0 ? '没拿到文件' : '拖进来的东西里没有 PDF' });
			                return;
			            }
			            uploadFile(pdf);
			        }
			    },
			    toolbar,
			    banners.length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '7px 9px 0' } }, ...banners),
			    workArea,
			    dropActive ? h('div', { className: 'p2i-drop' }, h(icons.UploadIcon, { size: 30 }), '松手就上传这份 PDF') : null);
			}

			module.exports = { Pdf2ImageWorkbench, TITLE };
		});

		const entry = __localRequire("./apply.cjs");
		exports.apply = entry.apply;
		exports.inject = entry.inject;
		exports.PACKAGE_NAME = entry.PACKAGE_NAME;
		exports.TAB_ID = entry.TAB_ID;
		exports.TAB_KIND = entry.TAB_KIND;
		exports.PANEL_ID = entry.PANEL_ID;
		exports.TITLE = entry.TITLE;
		return module.exports;
	}
});
