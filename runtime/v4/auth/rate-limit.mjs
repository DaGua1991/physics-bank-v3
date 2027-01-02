/**
 * 登录限流（M2）：按 key 的滑动窗口。默认 10 次 / 10 分钟（技术文档 §5.3）。
 * 仅限流，不锁定账号（Q6）。
 */
export function createRateLimiter({ limit = 10, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
    const buckets = new Map();

    function prune(key, current) {
        const list = buckets.get(key);
        if (!list) return [];
        const cutoff = current - windowMs;
        while (list.length > 0 && list[0] <= cutoff) list.shift();
        if (list.length === 0) buckets.delete(key);
        return list;
    }

    return {
        /** 记一次尝试；超额时返回 allowed:false 与建议等待秒数（本次不计入）。 */
        hit(key) {
            const current = now();
            const list = prune(key, current);
            if (list.length >= limit) {
                const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - current) / 1000));
                return { allowed: false, retryAfterSec };
            }
            list.push(current);
            buckets.set(key, list);
            return { allowed: true, retryAfterSec: 0 };
        },
        /** 成功后清零。 */
        reset(key) {
            buckets.delete(key);
        },
        /** 仅供测试/诊断：当前窗口内次数。 */
        count(key) {
            return prune(key, now()).length;
        }
    };
}
