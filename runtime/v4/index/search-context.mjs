/**
 * 查询侧的"观察者上下文"（M2）：由 guard 用 AsyncLocalStorage 带入每次请求，
 * 供 store 在检索（q）时决定用完整 haystack 还是去答案的 public haystack。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export const searchContext = new AsyncLocalStorage();

/** 当前请求是否必须以"学生且看不到答案"的口径检索（不搜 answer 字段）。 */
export function isPublicSearch() {
    return searchContext.getStore()?.publicOnly === true;
}
