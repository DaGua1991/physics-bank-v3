/**
 * 密码工具（M2）：scrypt 哈希/校验、密码策略、初始口令生成。
 * 存储格式：scrypt$N$r$p$saltB64$hashB64（技术文档 §3.3）。同步实现：单次 ~几十毫秒，配限流使用。
 */
import crypto from 'node:crypto';

export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 };

/** 弱口令判定：返回错误文案；合规返回 null。 */
export function passwordPolicyError(plain) {
    const value = typeof plain === 'string' ? plain : '';
    if (value.length < 10) return '密码至少 10 位';
    if (value.length > 128) return '密码最长 128 位';
    if (!/[A-Za-z]/.test(value)) return '密码需包含字母';
    if (!/[0-9]/.test(value)) return '密码需包含数字';
    return null;
}

export function hashPassword(plain, params = SCRYPT_PARAMS) {
    const salt = crypto.randomBytes(params.saltBytes);
    const derived = crypto.scryptSync(String(plain), salt, params.keylen, { N: params.N, r: params.r, p: params.p });
    return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(plain, stored) {
    const parts = String(stored ?? '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    let salt;
    let expected;
    try {
        salt = Buffer.from(parts[4], 'base64');
        expected = Buffer.from(parts[5], 'base64');
    } catch {
        return false;
    }
    if (salt.length === 0 || expected.length === 0) return false;
    let derived;
    try {
        derived = crypto.scryptSync(String(plain), salt, expected.length, { N, r, p });
    } catch {
        return false;
    }
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

/** 生成 14 位初始口令（含大写/小写/数字，去掉 0O1lI 易混字符）。 */
export function generateInitialPassword(length = 14) {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnpqrstuvwxyz';
    const digits = '23456789';
    const all = upper + lower + digits;
    const pick = (alphabet) => alphabet[crypto.randomInt(alphabet.length)];
    const chars = [pick(upper), pick(lower), pick(digits)];
    while (chars.length < length) chars.push(pick(all));
    // Fisher–Yates 洗牌
    for (let i = chars.length - 1; i > 0; i -= 1) {
        const j = crypto.randomInt(i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}

/** 校验用户名：3–32 位，字母数字下划线点连字符。返回错误文案或 null。 */
export function usernameError(username) {
    const value = String(username ?? '');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(value)) return '用户名需为 3–32 位字母/数字/下划线/点/连字符';
    return null;
}
