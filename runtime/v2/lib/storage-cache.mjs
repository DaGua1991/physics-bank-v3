/**
 * 存储统计缓存失效信号。
 *
 * storage.mjs 的 /storage 统计有 15s 缓存；设置保存、清理、快照增删恢复、
 * 文件管理器增删改都必须让缓存立刻失效，否则界面回旧值 / 看不到新快照。
 * 用模块级版本号解耦，避免 storage-files / jobs 反向 import storage。
 */
let version = 0;

export function invalidateStorageCache() {
    version += 1;
}

export function storageCacheVersion() {
    return version;
}
