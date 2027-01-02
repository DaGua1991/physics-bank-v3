/**
 * dsh-pdf2image 的宿主半边。
 *
 * 这一半活在 DSH 进程里，只做一件事：把「PDF → 高清 PNG」的能力通过
 * `/pdf2img/*` 路由暴露给浏览器半边。渲染全部在本机 Ghostscript 里跑，
 * 不联网、不上传、不装依赖。
 *
 * 浏览器半边（lib/client.js）只负责界面：预览全部页面、勾选、导出预览、导出。
 */

import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { GsEngine } = require('./host/gs.cjs');
const { DocumentStore } = require('./host/documents.cjs');
const { TaskRegistry } = require('./host/tasks.cjs');
const { createRoutes, registerRoutes, PREFIX } = require('./host/routes.cjs');

/**
 * 本插件需要的能力：`webServer`（注册 HTTP 路由：读取页信息、缩略图、导出）。
 * 不用 DSH 的模型通道，也不碰文件上传服务 —— PDF 字节走我们自己的路由。
 */
export const inject = ['webServer'];

/** 默认配置；profile 的 cordis.patch.yml 可以按 id 覆盖。 */
export const DEFAULT_CONFIG = {
    /** 逐页导出的默认分辨率（面板里可改）。 */
    defaultDpi: 300,
    /** 单次 gs 调用的硬超时（毫秒）：600 dpi 的大页要给它时间。 */
    timeoutMs: 30 * 60 * 1000,
    /** 显式指定 gs 路径；留空则自动探测（PATH → Homebrew → MacTeX）。 */
    gsPath: '',
    /** 拖拽上传的 PDF 落在这个目录，它同时也是这些文件的「源文件夹」。 */
    uploadDir: path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh', 'pdf2image', 'uploads'),
    /** 缩略图 / 预览图缓存目录。 */
    cacheRoot: path.join(os.tmpdir(), 'dsh-pdf2image', 'thumbs'),
    /** 渲染中转目录（PPM 之类的中间产物，任务结束就删）。 */
    workRoot: path.join(os.tmpdir(), 'dsh-pdf2image', 'work')
};

/**
 * 宿主插件主体。
 * @param ctx cordis 上下文（已注入 webServer）。
 * @param config 插件配置。
 */
export function apply(ctx, config) {
    const resolved = { ...DEFAULT_CONFIG, ...(config ?? {}) };
    const log = (message) => {
        const line = `[pdf2image] ${message}`;
        if (typeof ctx.logger?.info === 'function') ctx.logger.info(line);
        else console.log(line);
    };

    const engine = new GsEngine({
        gsPath: typeof resolved.gsPath === 'string' && resolved.gsPath.trim() !== '' ? resolved.gsPath.trim() : undefined,
        timeoutMs: resolved.timeoutMs,
        log
    });
    const status = engine.status();
    if (!status.found) {
        log('没找到 Ghostscript（gs），面板里会一直提示。装一个就好：brew install ghostscript');
    } else {
        log(`引擎：${status.gs}（Ghostscript ${status.gsVersion}）`);
    }

    const store = new DocumentStore({
        log,
        engine,
        uploadDir: resolved.uploadDir,
        cacheRoot: resolved.cacheRoot,
        workRoot: resolved.workRoot
    });
    const tasks = new TaskRegistry({ log });

    const routes = createRoutes({ store, engine, tasks, log, config: resolved });
    registerRoutes(ctx, routes, log);
    log(`已注册 ${routes.length} 条路由（前缀 ${PREFIX}）：本机渲染，导出默认写回 PDF 所在文件夹`);

    /** 卸载时清掉任务与临时目录，别把几百 MB 的中转文件留在磁盘上。 */
    ctx.effect(() => () => {
        tasks.dispose();
        log('已卸载，后台任务全部取消');
    }, 'pdf2image: dispose');
}
