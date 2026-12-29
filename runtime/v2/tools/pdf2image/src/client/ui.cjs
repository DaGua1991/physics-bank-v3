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
