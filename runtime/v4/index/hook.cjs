'use strict';

/**
 * v4 内存索引 → v3 的桥（CJS）。
 * v3 的 indexer.cjs / build.cjs 用 require 取本模块的 getStore()；未 setStore 时返回 null，v3 走原逻辑。
 * v4 侧（ESM）通过 `import hook from './hook.cjs'` 拿到同一实例并 setStore。
 */
let store = null;

module.exports = {
    setStore(next) {
        store = next || null;
    },
    getStore() {
        return store;
    }
};
