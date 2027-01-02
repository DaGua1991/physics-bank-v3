#!/usr/bin/env node
/**
 * 轮询等待某 URL 返回 200（可选校验响应包含某子串）。
 * 用法：node scripts/v4/http-wait.mjs <url> [timeoutSec=30] [expectSubstring]
 * 退出码：0 等到了；1 超时。
 */
const [url, timeoutArg = '30', expect = ''] = process.argv.slice(2);
const deadline = Date.now() + Number(timeoutArg) * 1000;

(async () => {
    if (!url) {
        console.error('用法：node scripts/v4/http-wait.mjs <url> [timeoutSec] [expectSubstring]');
        process.exit(1);
    }
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url);
            const text = await res.text();
            if (res.status === 200 && (!expect || text.includes(expect))) process.exit(0);
        } catch {
            /* 还没起来，继续等 */
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    console.error(`http-wait 超时：${url}`);
    process.exit(1);
})();
