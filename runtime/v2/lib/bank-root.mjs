/**
 * 共享运行态辅助：题库根动态解析、本机来源判断、本机自请求 origin。
 *
 * 为什么集中在这里：storage / jobs-api / toolbox / workbench
 * 以前都在模块注册时把 bankRoot() 算成常量，导致设置页热切换题库根后
 * 仍写旧根。统一改为「调用时取根」。
 */
import path from 'node:path';
import configStore from '../../config-store.cjs';

/** 当前生效题库根（每次调用现算，支持设置页热切换）。 */
export function activeBankRoot() {
    return path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
}

/** 是否本机回环来源（reveal / 打开文件夹等只能本机触发）。 */
export function isLoopbackRequest(req) {
    const address = String(req?.socket?.remoteAddress ?? '');
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * 内部自请求 origin：固定走 127.0.0.1 + 当前请求实际命中的本机端口，
 * 不信任 Host 头（LAN 场景 Host 可由客户端伪造）。
 */
export function localOrigin(req) {
    const port = Number(req?.socket?.localPort);
    if (Number.isFinite(port) && port > 0) return `http://127.0.0.1:${port}`;
    const host = String(req?.headers?.host ?? '127.0.0.1').replace(/^https?:\/\//, '');
    return `http://${host || '127.0.0.1'}`;
}

/** 内部自请求头：透传当前登录 Cookie，避免 publicMode 下自请求被自己 401。 */
export function internalHeaders(req, extra = {}) {
    const headers = { accept: 'application/json', ...extra };
    if (req?.headers?.cookie) headers.cookie = req.headers.cookie;
    return headers;
}
