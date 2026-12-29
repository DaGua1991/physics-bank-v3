'use strict';

/**
 * 后台任务登记处：导出动辄几十秒（300 dpi 的几百页），不能让浏览器干等一个
 * HTTP 连接。于是「开始导出」立刻返回一个 taskId，浏览器轮询 `/pdf2img/task`，
 * 拿进度、拿结果、随时取消。
 *
 * 任务对象只留在内存里，保留最近若干条；进程重启就没了 —— 符合「导出一个文件」
 * 这种一次性的语义。
 */

const { randomUUID } = require('node:crypto');

/** 保留多少条历史任务。 */
const HISTORY_LIMIT = 40;

/** 任务登记处。 */
class TaskRegistry {
    /**
     * @param options.log 日志。
     */
    constructor(options = {}) {
        this.log = options.log ?? (() => {});
        this.tasks = new Map();
        this.order = [];
    }

    /**
     * 起一个后台任务。
     *
     * @param options.kind 任务类型（'render' / 'long' / 'sheet' / 'preview'）。
     * @param options.label 人话标签。
     * @param options.total 总步数（用于百分比）。
     * @param options.run 真正的活：(task) => Promise<result>。
     * @returns {object} 任务快照。
     */
    start(options) {
        const task = {
            id: randomUUID().slice(0, 8),
            kind: options.kind ?? 'task',
            label: options.label ?? '处理中',
            status: 'running',
            done: 0,
            total: Math.max(1, options.total ?? 1),
            detail: '',
            startedAt: Date.now(),
            finishedAt: null,
            result: null,
            error: null,
            controller: new AbortController(),
            /** 更新进度。 */
            report: (done, detail) => {
                if (typeof done === 'number' && Number.isFinite(done)) task.done = done;
                if (typeof detail === 'string') task.detail = detail;
            }
        };

        this.tasks.set(task.id, task);
        this.order.push(task.id);
        this.trim();

        const signal = task.controller.signal;
        Promise.resolve()
            .then(() => options.run(task, signal))
            .then((result) => {
                if (signal.aborted) {
                    task.status = 'cancelled';
                } else {
                    task.status = 'done';
                    task.result = result ?? null;
                    task.done = task.total;
                }
                task.finishedAt = Date.now();
            })
            .catch((error) => {
                task.finishedAt = Date.now();
                if (signal.aborted || error?.code === 'cancelled') {
                    task.status = 'cancelled';
                    task.error = null;
                } else {
                    task.status = 'error';
                    task.error = {
                        code: error?.code ?? 'failed',
                        message: error?.message ?? String(error)
                    };
                    this.log(`任务 ${task.id}（${task.kind}）失败：${task.error.message}`);
                }
            });

        return this.snapshot(task);
    }

    /**
     * 取消一个任务。
     * @param id 任务 id。
     * @returns {object|null} 任务快照。
     */
    cancel(id) {
        const task = this.tasks.get(String(id ?? ''));
        if (task === undefined) return null;
        if (task.status === 'running') {
            task.controller.abort();
            task.status = 'cancelled';
            task.finishedAt = Date.now();
        }
        return this.snapshot(task);
    }

    /** 取一个任务。 */
    get(id) {
        const task = this.tasks.get(String(id ?? ''));
        return task === undefined ? null : this.snapshot(task);
    }

    /** 删除一条已结束任务记录（不删除已导出的文件）。 */
    remove(id) {
        const key = String(id ?? '');
        const task = this.tasks.get(key);
        if (task === undefined) return null;
        if (task.status === 'running') {
            throw Object.assign(new Error('任务进行中，不能删除'), { code: 'busy' });
        }
        const snap = this.snapshot(task);
        this.tasks.delete(key);
        this.order = this.order.filter((entry) => entry !== key);
        return snap;
    }

    /** 列出所有任务（新→旧）。 */
    list() {
        return this.order.map((id) => this.snapshot(this.tasks.get(id))).reverse();
    }

    /**
     * 任务快照（可 JSON 序列化）。
     * @param task 任务。
     * @returns {object} 快照。
     */
    snapshot(task) {
        if (task === undefined) return null;
        return {
            id: task.id,
            kind: task.kind,
            label: task.label,
            status: task.status,
            done: task.done,
            total: task.total,
            ratio: task.total > 0 ? Math.min(1, task.done / task.total) : 0,
            detail: task.detail,
            startedAt: task.startedAt,
            finishedAt: task.finishedAt,
            ms: (task.finishedAt ?? Date.now()) - task.startedAt,
            result: task.result,
            error: task.error
        };
    }

    /** 只保留最近若干条。 */
    trim() {
        while (this.order.length > HISTORY_LIMIT) {
            const id = this.order.shift();
            const task = this.tasks.get(id);
            if (task?.status === 'running') task.controller.abort();
            this.tasks.delete(id);
        }
    }

    /** 插件卸载时把所有任务掐掉。 */
    dispose() {
        for (const task of this.tasks.values()) {
            if (task.status === 'running') task.controller.abort();
        }
        this.tasks.clear();
        this.order = [];
    }
}

module.exports = { TaskRegistry, HISTORY_LIMIT };
