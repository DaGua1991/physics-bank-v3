/**
 * 进程内串行锁（M3）：把"读-改-写"型操作串成队列，避免同一状态文件互相覆盖。
 * 单进程 Node 内有效；跨进程仍依赖"单实例 + 单写者"前提（见方案 §13）。
 */
export function createMutex() {
    let tail = Promise.resolve();
    let pending = 0;

    /** 按到达顺序执行 fn；fn 抛错不影响后续排队。 */
    function run(fn) {
        pending += 1;
        const next = tail.then(() => fn(), () => fn());
        tail = next.then(() => undefined, () => undefined).then(() => { pending -= 1; });
        return next;
    }

    function idle() {
        return tail;
    }

    return { run, idle, get pending() { return pending; } };
}
