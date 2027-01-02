/**
 * 会话库（M2）：<stateDir>/accounts/sessions.json（0600、原子写、旧文件留 .bak）。
 * 只存 sha256(sid)；闲置 30 分钟 / 绝对 12 小时；单用户最多 10 个会话（超出淘汰最旧）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function sha256(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function writeAtomicJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.bak`); } catch { /* ignore */ }
    }
    fs.renameSync(temp, file);
}

export function createSessions({
    stateDir,
    idleMs = 30 * 60 * 1000,
    absoluteMs = 12 * 60 * 60 * 1000,
    maxPerUser = 10,
    now = () => Date.now(),
    log = () => {}
}) {
    const dir = path.join(stateDir, 'accounts');
    const file = path.join(dir, 'sessions.json');
    /** @type {Map<string, object>} sidHash → session */
    let sessions = new Map();
    let dirtySince = 0;

    function load() {
        try {
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            const list = Array.isArray(raw) ? raw : Array.isArray(raw?.sessions) ? raw.sessions : [];
            sessions = new Map(list.filter((item) => item && typeof item.sidHash === 'string').map((item) => [item.sidHash, item]));
        } catch {
            sessions = new Map();
        }
    }

    function persist() {
        try {
            writeAtomicJson(file, { sessions: [...sessions.values()] });
            dirtySince = 0;
        } catch (error) {
            log(`[v4-session] 落盘失败：${String(error?.message ?? error)}`);
        }
    }

    function isExpired(session, current = now()) {
        if (!session) return true;
        if (current >= session.expiresAt) return true; // 绝对过期
        if (current - session.lastSeenAt > idleMs) return true; // 闲置过期
        return false;
    }

    function pruneExpired() {
        const current = now();
        let removed = 0;
        for (const [key, session] of sessions) {
            if (isExpired(session, current)) {
                sessions.delete(key);
                removed += 1;
            }
        }
        return removed;
    }

    load();
    if (pruneExpired() > 0) persist();

    return {
        file,
        idleMs,
        absoluteMs,
        maxPerUser,

        /** 签发新会话；单用户超上限时淘汰最旧的。返回 {sid, csrfToken, session}。 */
        create(user) {
            const current = now();
            const mine = [...sessions.values()].filter((session) => session.uid === user.id).sort((a, b) => a.issuedAt - b.issuedAt);
            while (mine.length >= maxPerUser) {
                const oldest = mine.shift();
                sessions.delete(oldest.sidHash);
            }
            const sid = crypto.randomBytes(32).toString('base64url');
            const csrfToken = crypto.randomBytes(32).toString('base64url');
            const session = {
                sidHash: sha256(sid),
                uid: user.id,
                issuedAt: current,
                lastSeenAt: current,
                expiresAt: current + absoluteMs,
                csrfToken,
                sessionVersion: Number(user.sessionVersion) || 1
            };
            sessions.set(session.sidHash, session);
            persist();
            return { sid, csrfToken, session };
        },

        /** 按 sid 取会话；过期/不存在返回 null。不在这里校验用户状态与 sessionVersion（guard 做）。 */
        resolve(sid) {
            if (!sid) return null;
            const key = sha256(String(sid));
            const session = sessions.get(key);
            if (!session) return null;
            if (isExpired(session)) {
                sessions.delete(key);
                persist();
                return null;
            }
            return session;
        },

        /** 滑动更新 lastSeenAt（最多每 60 s 落盘一次 lastSeen）。 */
        touch(session) {
            const current = now();
            session.lastSeenAt = current;
            if (dirtySince === 0) dirtySince = current;
            if (current - dirtySince > 60 * 1000) persist();
        },

        destroy(sid) {
            const key = sha256(String(sid));
            if (!sessions.has(key)) return false;
            sessions.delete(key);
            persist();
            return true;
        },

        destroyByHash(sidHash) {
            if (!sessions.has(sidHash)) return false;
            sessions.delete(sidHash);
            persist();
            return true;
        },

        destroyAllForUser(uid) {
            let removed = 0;
            for (const [key, session] of sessions) {
                if (session.uid === uid) {
                    sessions.delete(key);
                    removed += 1;
                }
            }
            if (removed > 0) persist();
            return removed;
        },

        countForUser(uid) {
            let count = 0;
            for (const session of sessions.values()) if (session.uid === uid) count += 1;
            return count;
        }
    };
}
