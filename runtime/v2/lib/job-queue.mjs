/**
 * 任务队列公共层：统一排队、并发和活跃任务表。
 *
 * 领域错误处理、取消和落盘仍由各任务模块负责；队列只保证：
 *   - 同 id 不重复排队
 *   - 达到并发上限时等待
 *   - run 抛错不会卡死后续任务
 */
export function createJobQueue({ concurrency = 1, run, onError = null } = {}) {
    if (typeof run !== 'function') throw new TypeError('job queue 需要 run(job)');
    const pending = [];
    const active = new Map();
    let pumping = false;

    function pump() {
        if (pumping) return;
        pumping = true;
        try {
            while (active.size < concurrency && pending.length > 0) {
                const job = pending.shift();
                if (!job || job.cancelRequested === true || job.status === 'cancelled') continue;
                const id = String(job.id ?? '');
                if (id !== '' && active.has(id)) continue;
                const promise = Promise.resolve()
                    .then(() => run(job))
                    .catch((error) => { try { onError?.(error, job); } catch { /* ignore */ } })
                    .finally(() => { if (id !== '') active.delete(id); setImmediate(pump); });
                if (id !== '') active.set(id, promise);
            }
        } finally {
            pumping = false;
        }
    }

    return {
        enqueue(job) { if (!job) return; pending.push(job); setImmediate(pump); },
        remove(id) {
            const key = String(id ?? '');
            for (let i = pending.length - 1; i >= 0; i -= 1) if (String(pending[i]?.id ?? '') === key) pending.splice(i, 1);
        },
        has(id) { return active.has(String(id ?? '')); },
        get pending() { return pending.length; },
        get size() { return active.size; }
    };
}
