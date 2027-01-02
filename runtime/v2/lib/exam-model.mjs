/**
 * 考试阅卷 · 模型 Key 判定（只读，不导出密钥本身到响应/日志）。
 * 口径与 judge-jobs.mjs 的 keyValue() 一致：
 *   1. 环境变量 DEEPSEEK_API_KEY
 *   2. ~/.config/keyanke/deepseek.key
 *   3. 外部模型 store 中已启用的 deepseek provider
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExternalStore } from './model-gateway.mjs';

/** 测试可用 PB3_MODEL_KEY_FILE 指向不存在的文件，确保「无 Key」分支确定性（不读真实 Key）。 */
function keyFile() {
    return process.env.PB3_MODEL_KEY_FILE || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.config', 'keyanke', 'deepseek.key');
}

export function modelKeyValue() {
    const env = String(process.env.DEEPSEEK_API_KEY || '').trim();
    if (env !== '') return env;
    try {
        const text = fs.readFileSync(keyFile(), 'utf8').trim();
        if (text) return text;
    } catch { /* 没配置 */ }
    try {
        const store = readExternalStore();
        const providers = Array.isArray(store?.providers) ? store.providers : [];
        const provider = providers.find((item) => item && item.enabled !== false && item.apiKey
            && /deepseek/i.test(`${item.baseUrl || ''} ${item.name || ''} ${item.model || ''}`));
        if (provider) return String(provider.apiKey).trim();
        const any = providers.find((item) => item && item.enabled !== false && item.apiKey);
        if (any) return String(any.apiKey).trim();
    } catch { /* store 读取失败视为无 Key */ }
    return '';
}

export function hasModelKey() {
    return modelKeyValue() !== '';
}
