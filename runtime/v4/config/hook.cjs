'use strict';

/**
 * v4 配置快照桥（CR-03）——供 v3 的 CJS 模块（config-store 等）同步读取 v4 启动时加载的配置。
 * v4 侧（ESM）在 server.cjs 启动加载配置后调用 setConfig；未设置时 getConfig() 返回 null（v3 旧默认生效）。
 */
let snapshot = null;

module.exports = {
    setConfig(next) {
        snapshot = next || null;
    },
    getConfig() {
        return snapshot;
    }
};
